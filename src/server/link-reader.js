import { z } from "zod";
import { readResponseBytes } from "../web/ingest/web-page.js";
import { readArticle } from "./x-article.js";

/*
 * Reads originals the server cannot take from the page itself: X posts through
 * FxTwitter or the owner's own xread service, and refused pages or PDFs
 * through Jina Reader. Messages are in Chinese because the owner sees them.
 */

const FX_ORIGIN = "https://api.fxtwitter.com";
const JINA_ORIGIN = "https://r.jina.ai";
const MAX_BYTES = 5 * 1024 * 1024;
/** FxTwitter gives about thirty posts at a time. */
const FX_READS = 8;
const FX_TIMEOUT_MS = 18_000;
const XREAD_TIMEOUT_MS = 12_000;
const XREAD_NOTE = "（这份原文由备用来源读取，不含图片和视频，请到原帖查看）";

/** Why an original could not be read, as the owner will read it. */
export class LinkReadError extends Error {}

/** With `complete` false only a part was read, which must not be saved as the whole. @typedef {{ title: string, text: string, complete: boolean }} LinkText */

const POST_HOSTS = new Set(["x.com", "twitter.com", "fxtwitter.com", "vxtwitter.com", "fixupx.com"]);

/** The number of an X post. Its page is an empty shell, so it cannot be read as a web page. @param {URL} url */
export function postId(url) {
  if (!POST_HOSTS.has(url.hostname.replace(/^(?:www|mobile|m)\./, ""))) return "";
  return /^\/(?:i\/(?:web\/)?status|(?!i\/)\w{1,15}\/(?:status|article))\/(?<id>\d{1,20})(?:\/|$)/.exec(url.pathname)?.groups?.id ?? "";
}

const FxPost = z.object({
  id: z.string(),
  replying_to: z.object({ screen_name: z.string() }).nullish(),
  text: z.string(),
  created_at: z.string(),
  author: z.object({ name: z.string(), screen_name: z.string() }),
  article: z.unknown().optional(),
  media: z.object({ photos: z.array(z.object({ url: z.string() })).nullish(), videos: z.array(z.unknown()).nullish() }).nullish(),
  quote: z.object({ text: z.string(), author: z.object({ screen_name: z.string() }) }).nullish(),
});
const FxThread = z.object({ status: FxPost, thread: z.array(FxPost).nullish() });
/** @typedef {import("zod").infer<typeof FxPost>} Post */

const XreadThread = z.object({
  author: z.string(),
  truncated: z.boolean(),
  meta: z.object({ incomplete: z.array(z.string()) }),
  posts: z.array(z.object({ created_at: z.string(), text: z.string(), article_title: z.string().nullish() })).min(1),
  quoted: z.array(z.object({ author: z.string().nullish(), text: z.string().nullish() })),
});

/** @param {{ upstreamFetch?: typeof fetch, xread?: { url: string, token: string } | null }} [options] */
export function createLinkReader({ upstreamFetch = globalThis.fetch, xread = null } = {}) {
  /** @param {string} url @param {string} accept @param {AbortSignal} signal @param {Record<string, string>} [headers] */
  async function readText(url, accept, signal, headers = {}) {
    try {
      const response = await upstreamFetch(url, { headers: { Accept: accept, "User-Agent": "return-zero", ...headers }, redirect: "error", signal });
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw new LinkReadError(`读取服务返回了 HTTP ${response.status}。`);
      }
      if (!(response.headers.get("content-type") || "").toLowerCase().startsWith(accept)) throw new LinkReadError("读取服务返回的不是正文。");
      return new TextDecoder().decode(await readResponseBytes(response, MAX_BYTES));
    } catch (error) {
      if (error instanceof LinkReadError) throw error;
      throw new LinkReadError(signal.aborted ? "读取服务响应太慢。" : "没能从读取服务拿到内容。");
    }
  }

  /** The author's whole thread, or null when some of it is missing. @param {string} id @param {AbortSignal} signal @returns {Promise<LinkText | null>} */
  async function readWithFx(id, signal) {
    const read = async (/** @type {string} */ from) => FxThread.parse(JSON.parse(await readText(`${FX_ORIGIN}/2/thread/${from}`, "application/json", signal)));
    const { status, thread } = await read(id);
    /** @type {Map<string, Post>} */
    const own = new Map();
    const collect = (/** @type {Post[]} */ posts) => {
      for (const post of posts) if (post.author.screen_name === status.author.screen_name) own.set(post.id, post);
      return [...own.values()].sort((a, b) => a.id.length - b.id.length || a.id.localeCompare(b.id));
    };
    let posts = collect(status.article ? [...(thread ?? []), status] : thread ?? []);
    // The answer never says whether it is whole, so read on from the last post until nothing new comes.
    for (let reads = 1, before = 0; posts.length > 1 && posts.length > before; reads += 1) {
      if (reads >= FX_READS) return null;
      before = posts.length;
      posts = collect((await read(String(posts.at(-1)?.id))).thread ?? []);
    }
    if (!posts.length) posts = [status];
    // A first post that still answers its own author means the beginning is missing.
    if (posts.at(0)?.replying_to?.screen_name === status.author.screen_name) return null;
    const sections = [];
    let title = "";
    for (const { text, article, media, quote } of posts) {
      const story = article ? readArticle(article, text) : null;
      if (article && !story) return null;
      const extras = [
        ...(media?.photos ?? []).map(({ url }) => `![配图](${url})`),
        ...(media?.videos?.length ? ["（这条帖子有视频，请到原帖观看）"] : []),
        ...(quote ? [quoteOf(quote.author.screen_name, quote.text)] : []),
      ];
      if (story) {
        sections.push([title && story.heading, story.markdown, ...extras.map(hardBreaks)].filter(Boolean).join("\n\n"));
        title ||= story.title;
      } else sections.push(hardBreaks([text, ...extras].filter(Boolean).join("\n\n")));
    }
    const { name, screen_name: handle } = status.author;
    return { ...compose(name, `${name}（@${handle}）`, String(posts.at(0)?.created_at), sections, title), complete: true };
  }

  /** xread gives text only, and does not say whether the post has images. @param {string} id @param {{ url: string, token: string }} service @param {AbortSignal} signal @returns {Promise<LinkText>} */
  async function readWithXread(id, service, signal) {
    const within = AbortSignal.any([signal, AbortSignal.timeout(XREAD_TIMEOUT_MS)]);
    const { author, posts, quoted, truncated, meta } = XreadThread.parse(JSON.parse(
      await readText(`${service.url}/tweet/${id}`, "application/json", within, { Authorization: `Bearer ${service.token}` }),
    ));
    if (posts.every(({ text }) => !text.trim())) throw new LinkReadError("这条帖子没有读到文字。");
    const quotes = quoted.flatMap((quote) => (quote.text ? [quoteOf(quote.author ?? "未知", quote.text)] : []));
    return {
      ...compose(`@${author}`, `@${author}`, String(posts.at(0)?.created_at), [...posts.map(({ text }) => text), ...quotes, XREAD_NOTE].map(hardBreaks),
        posts.find((post) => post.article_title)?.article_title),
      // A quoted post that cannot be read does not make this one incomplete.
      complete: !truncated && meta.incomplete.every((reason) => reason.startsWith("quote_")),
    };
  }

  return {
    /** FxTwitter first; xread for incomplete originals and failures. @param {string} id @param {AbortSignal} signal @returns {Promise<LinkText>} */
    async readPost(id, signal) {
      const post = await readWithFx(id, AbortSignal.any([signal, AbortSignal.timeout(FX_TIMEOUT_MS)])).catch(() => null);
      if (post) return post;
      if (signal.aborted || !xread) throw new LinkReadError("没有读到帖子全文，可能是长文章、帖子太长或不公开。");
      return readWithXread(id, xread, signal);
    },

    /** The address goes to Jina, so only links the owner gave come here. @param {string} url @param {AbortSignal} signal @returns {Promise<LinkText>} */
    async readViaJina(url, signal) {
      const page = await readText(`${JINA_ORIGIN}/${url}`, "text/plain", signal);
      const marker = "\nMarkdown Content:\n";
      const at = page.indexOf(marker);
      const head = page.slice(0, Math.max(at, 0));
      const title = /^Title: (?<title>.+)$/m.exec(head)?.groups?.title?.trim() ?? "";
      const text = at < 0 ? "" : page.slice(at + marker.length).trim();
      // Apart from the cache note, a warning means the page failed or asked for a check.
      if (text.length < 80 || /^Warning: (?!This is a cached)/m.test(head)
        || /just a moment|captcha|安全验证|^(?:登录|log ?in|sign ?in)\s*(?:$|[-–|_·])/i.test(title)) throw new LinkReadError("代读没有拿到正文。");
      return { title: title || new URL(url).hostname, text, complete: true };
    },
  };
}

/** @param {string} author @param {string} text */
function quoteOf(author, text) {
  return `引用 @${author}：\n${text}`.replace(/^/gm, "> ");
}

/** A single line break in a post would be lost in Markdown. @param {string} text */
function hardBreaks(text) {
  return text.trim().replace(/(?<=[^\n])\n(?=[^\n])/g, "  \n");
}

/** @param {string} name @param {string} author @param {string} createdAt @param {string[]} sections @param {string | null} [title] */
function compose(name, author, createdAt, sections, title) {
  const time = Date.parse(createdAt);
  const opening = Array.from(sections.join("\n").split("\n").find((line) => line.trim() && !line.startsWith("!["))?.trim() ?? "图片");
  return {
    title: title?.trim() || `${name}：${opening.slice(0, 30).join("")}${opening.length > 30 ? "…" : ""}`,
    text: `作者：${author}${Number.isFinite(time) ? ` · ${new Date(time).toISOString().slice(0, 10)}` : ""}\n\n${sections.join("\n\n---\n\n")}`,
  };
}

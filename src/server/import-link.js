import { AgentApiError, MAX_MARKDOWN_CHARS, hashOf } from "./agent-api.js";
import { LinkReadError, postId } from "./link-reader.js";

/*
 * Saves the original behind a link, whole or not at all. The page itself comes
 * first; X posts and refused pages go through the link reader.
 */

/** Agents wait two minutes at most. */
export const IMPORT_TIMEOUT_MS = 110_000;
const POST_TIMEOUT_MS = 30_000;
const JINA_TIMEOUT_MS = 25_000;

/** @type {Map<string, string>} */
const REASONS = new Map([
  ["bad_url", "这不是有效的网页链接。"], ["blocked_address", "只支持公开网页。"], ["too_large", "文章太长，画布放不下。"],
  ["blocked", "网站拒绝访问，或需要登录。"], ["empty", "没有读到正文。"], ["not_found", "这个网页不存在。"],
  ["unsupported", "暂不支持这类链接。"], ["upstream_status", "网站返回了错误。"], ["timeout", "网站响应太慢。"],
  ["cancelled", "没有读到原文。"], ["changed", "没有读到原文。"],
]);

/**
 * @param {{
 *   agentApi: ReturnType<typeof import("./agent-api.js").createAgentApi>,
 *   readSource: ReturnType<typeof import("./source-article.js").createSourceReader>,
 *   links: ReturnType<typeof import("./link-reader.js").createLinkReader>,
 *   timeoutMs?: number,
 *   log?: (message: string) => void,
 * }} options
 */
export function createLinkImporter({ agentApi, readSource, links, timeoutMs = IMPORT_TIMEOUT_MS, log = () => {} }) {
  /** Fails with a LinkReadError when the original could not be had; nothing is saved then. @param {{ url: string, title?: string, tags?: string[] }} input @param {AbortSignal} signal */
  return async function importLink({ url, title, tags }, signal) {
    const source = sourceOf(url);
    const post = postId(source);
    const over = AbortSignal.timeout(timeoutMs);
    const within = AbortSignal.any([signal, over]);

    /** @param {(signal: AbortSignal) => Promise<import("./link-reader.js").LinkText>} read @param {number} ms */
    const relay = async (read, ms) => {
      const original = await read(AbortSignal.any([within, AbortSignal.timeout(ms)])).catch((error) => {
        throw error instanceof LinkReadError ? error : new LinkReadError("没有读到原文。");
      });
      if (!original.complete) throw new LinkReadError("只读到一部分原文。");
      if (original.text.length > MAX_MARKDOWN_CHARS) throw new LinkReadError("文章太长，画布放不下。");
      return readSource({ url: source, original }, within);
    };
    const read = async () => {
      if (post) return relay((reading) => links.readPost(post, reading), POST_TIMEOUT_MS);
      try {
        return await readSource({ url: source }, within);
      } catch (error) {
        if (!(error instanceof AgentApiError) || !error.relay || within.aborted) throw error;
        const reason = error.code === "unsupported" ? "" : REASONS.get(error.code) ?? "";
        return relay((reading) => links.readViaJina(source.href, reading), JINA_TIMEOUT_MS).catch((failure) => {
          throw failure instanceof LinkReadError ? new LinkReadError(`${reason}${failure.message}`) : failure;
        });
      }
    };

    let reading = false;
    try {
      const id = `link-${await hashOf(post ? `x:${post}` : source.href)}`;
      return await agentApi.createTopic({
        id, title, tags, signal: within,
        async read() {
          reading = true;
          const article = await read();
          reading = false;
          return article;
        },
        onRecordError(error) {
          log(`MCP import_link saved document but failed to record its id: ${error instanceof Error ? error.message : String(error)}`);
        },
      });
    } catch (error) {
      if (over.aborted && (reading || error instanceof AgentApiError || error instanceof LinkReadError)) {
        throw new LinkReadError("读取时间太长，已经停止。");
      }
      if (error instanceof AgentApiError) throw new LinkReadError(REASONS.get(error.code) ?? "连不上这个网站。");
      throw error;
    }
  };
}

/** The same page under one address, whatever part or campaign the link names. @param {string} raw */
function sourceOf(raw) {
  let url;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new LinkReadError("这不是有效的网页链接。");
  }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) throw new LinkReadError("只支持公开的网页链接。");
  if (!/^#[/!]/.test(url.hash)) url.hash = "";
  for (const name of [...url.searchParams.keys()]) if (name.startsWith("utm_")) url.searchParams.delete(name);
  if (url.href.length > 2000) throw new LinkReadError("这不是有效的网页链接。");
  return url;
}

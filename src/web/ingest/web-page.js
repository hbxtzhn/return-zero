import { MAX_PDF_BYTES } from "../../core/pdf-shared.js";
import { markdownImageUrl } from "./article.js";

/*
 * The rules for saving a web page as a document: which addresses are
 * supported, what a failure means, and how many images to keep. The browser's
 * import and the server's import_link tool share them, so nothing here needs a
 * browser or knows where documents are stored.
 */

export const URL_FETCH_CAP_BYTES = 25 * 1024 * 1024;
const IMAGE_MAX_COUNT = 40;
const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
const ARTICLE_IMAGE_BUDGET_BYTES = 30 * 1024 * 1024;
const IMAGE_FETCH_CONCURRENCY = 4;

export const PASTE_TEXT_HINT = "Copy the article's full text and paste it into the box instead.";
export const VIDEO_UNSUPPORTED = "Video links aren't supported yet. Articles, web pages, and PDFs can be saved.";
const BLOCKED_COPY = "This site blocks automatic fetching or needs a login.";
const EMPTY_COPY = "This page shows no readable text without running its scripts or signing in.";

/**
 * @typedef {{ bytes: Uint8Array, contentType: string, url: URL, via: string }} Fetched
 */

/** A failure the user can act on; `message` is shown as-is. */
export class UrlImportError extends Error {
  /** @param {string} message @param {string} [code] @param {boolean} [members] The page is only for people who signed in or paid. */
  constructor(message, code = "", members = false) {
    super(message);
    this.name = "UrlImportError";
    this.code = code;
    this.members = members;
  }
}

/**
 * The article on a fetched page. `extract` turns HTML into Markdown.
 * @template {{ title: string, markdown: string, images: string[] }} A
 * @param {Fetched} fetched @param {URL} inputUrl
 * @param {(html: string, pageUrl: URL) => A | Promise<A>} extract
 * @returns {Promise<{ title: string, markdown: string, images: string[] }>}
 */
export async function articleFromPage(fetched, inputUrl, extract) {
  if (looksLikeLoginPage(fetched.url, inputUrl)) throw new UrlImportError(`${BLOCKED_COPY} ${PASTE_TEXT_HINT}`, "blocked", true);
  const text = decodeText(fetched.bytes, fetched.contentType);
  const article = /^text\/(plain|markdown)/i.test(fetched.contentType)
    ? { title: "", markdown: text.trim() ? `${text.trim()}\n` : "", images: [] }
    : await extract(text, fetched.url);
  if (!article.markdown) throw new UrlImportError(`${EMPTY_COPY} ${PASTE_TEXT_HINT}`, "empty");
  return { title: article.title || titleFromUrl(fetched.url) || "Web Document", markdown: article.markdown, images: article.images };
}

/**
 * Saves images into a staging area. `ingestId` is empty when none made it;
 * otherwise the caller adopts or discards it.
 * @param {string[]} urls
 * @param {{ serverFetch: any, store: any, signal?: AbortSignal | null, onProgress?: any }} options
 * @returns {Promise<{ names: Map<string, string>, ingestId: string }>}
 */
export async function stageArticleImages(urls, { serverFetch, store, signal = null, onProgress = null }) {
  const none = { names: new Map(), ingestId: "" };
  if (!urls.length || typeof store.createStaging !== "function") return none;
  let ingestId;
  try {
    ingestId = (await store.createStaging()).ingest_id;
  } catch {
    return none;
  }
  const names = await saveArticleImages(urls, { serverFetch, store, ingestId, signal, onProgress });
  if (names.size) return { names, ingestId };
  await store.discardStaging?.(ingestId).catch(() => {});
  return none;
}

/** Points an extracted article's images at the saved files. @param {string} markdown @param {Map<string, string>} names */
export function useSavedImages(markdown, names) {
  for (const [url, name] of names) markdown = markdown.split(`](${markdownImageUrl(url)})`).join(`](asset:${name})`);
  return markdown;
}

/**
 * Downloads article images through the server into a staging area, a few at
 * a time, within the count and byte caps. Returns url → asset name for the
 * ones that made it; the rest keep their original address.
 * @param {string[]} urls
 * @param {{ serverFetch: any, store: any, ingestId: string, signal?: AbortSignal | null, onProgress?: any }} options
 */
async function saveArticleImages(urls, { serverFetch, store, ingestId, signal = null, onProgress = null }) {
  /** @type {Map<string, string>} */
  const saved = new Map();
  const queue = urls.slice(0, IMAGE_MAX_COUNT).map((url, index) => ({ url, index }));
  let budget = ARTICLE_IMAGE_BUDGET_BYTES;
  let done = 0;
  const total = queue.length;
  async function worker() {
    while (queue.length && !signal?.aborted) {
      const job = /** @type {{ url: string, index: number }} */ (queue.shift());
      try {
        const fetched = await serverFetch(new URL(job.url), { capBytes: IMAGE_MAX_BYTES, signal: signal ?? undefined });
        const ext = imageExtension(fetched.contentType, fetched.bytes);
        if (!ext || !fetched.bytes.byteLength || fetched.bytes.byteLength > IMAGE_MAX_BYTES) continue;
        if (fetched.bytes.byteLength > budget) continue;
        budget -= fetched.bytes.byteLength;
        const name = `web-image-${String(job.index + 1).padStart(3, "0")}.${ext}`;
        await store.putStagedAsset(ingestId, name, fetched.bytes);
        saved.set(job.url, name);
      } catch {
        // Keep the original address for this one.
      } finally {
        done += 1;
        onProgress?.({ phase: "images", index: done, total });
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(IMAGE_FETCH_CONCURRENCY, queue.length) }, worker));
  return saved;
}

/** @param {string} contentType @param {Uint8Array} bytes */
function imageExtension(contentType, bytes) {
  const type = String(contentType || "").toLowerCase();
  if (type.includes("image/png")) return "png";
  if (type.includes("image/jpeg") || type.includes("image/jpg")) return "jpg";
  if (type.includes("image/gif")) return "gif";
  if (type.includes("image/webp")) return "webp";
  if (type.includes("image/svg")) return "svg";
  // Some image hosts answer application/octet-stream: sniff the bytes.
  const b = bytes || new Uint8Array(0);
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return "gif";
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return "webp";
  return "";
}

/** Turns any fetch failure into copy the user can act on. @param {unknown} error */
export function asImportError(error) {
  if (error instanceof UrlImportError) return error;
  const err = /** @type {any} */ (error);
  const code = String(err?.code || "");
  const upstream = Number(err?.upstreamStatus || 0);
  const message = err instanceof Error ? err.message : String(error);
  if (code === "blocked_address") return new UrlImportError(message, code);
  if (code === "unauthorized" || code === "locked" || err?.status === 401) return new UrlImportError("Unlock editing to import links.", "locked");
  const members = upstream === 401 || upstream === 402 || upstream === 407;
  if ([401, 403, 407, 429, 451].includes(upstream)) return new UrlImportError(`${BLOCKED_COPY} ${PASTE_TEXT_HINT}`, "blocked", members);
  if (upstream === 404 || upstream === 410) return new UrlImportError(`That page wasn't found (HTTP ${upstream}). Check the link.`, "not_found");
  if (upstream) return new UrlImportError(`That page couldn't be fetched right now (HTTP ${upstream}). ${PASTE_TEXT_HINT}`, "upstream_status", members);
  if (/exceeds|larger than/i.test(message)) return new UrlImportError(`${message} ${PASTE_TEXT_HINT}`, "too_large");
  const detail = message && !/^(Failed to fetch|NetworkError|Load failed|TypeError)/i.test(message) ? ` (${message.replace(/\.$/, "")})` : "";
  return new UrlImportError(`That page couldn't be fetched right now${detail}. ${PASTE_TEXT_HINT}`, code || "fetch_failed");
}

/** Sites send readers who aren't signed in to a login page. @param {URL} finalUrl @param {URL} inputUrl */
function looksLikeLoginPage(finalUrl, inputUrl) {
  if (finalUrl.href === inputUrl.href) return false;
  const text = `${finalUrl.hostname}${finalUrl.pathname}`.toLowerCase();
  return /(^|[./])(passport|login|signin|sso|accounts?)\.|\/(login|signin|sign_in|sign-in|signup|passport|account\/login|accounts\/login)(\/|$)/.test(text);
}

/** @param {URL} url */
export function isVideoUrl(url) {
  const host = url.hostname.toLowerCase().replace(/^(www|m)\./, "");
  const path = url.pathname;
  if (host === "b23.tv") return true;
  if (host === "bilibili.com" && /^\/(video|bangumi|festival)\//.test(path)) return true;
  if ((host === "youtube.com" || host === "music.youtube.com") && /^\/(watch|shorts|live|embed)/.test(path)) return true;
  if (host === "youtu.be" || host === "vimeo.com" || host === "v.qq.com" || host === "douyin.com" || host === "v.douyin.com" || host === "ixigua.com") return true;
  if (host === "channels.weixin.qq.com") return true;
  return /\.(mp4|m4v|mov|webm|mkv|m3u8)$/i.test(path);
}

/** @param {URL} url */
export function arxivIdOf(url) {
  const host = url.hostname.toLowerCase();
  if (!["arxiv.org", "www.arxiv.org", "ar5iv.labs.arxiv.org", "ar5iv.org"].includes(host)) return "";
  const match = /^\/(?:abs|pdf|html)\/([^/?#]+?)(?:\.pdf)?\/?$/.exec(url.pathname);
  return match ? match[1] : "";
}

/** @param {URL} url */
export function preferredHtmlUrl(url) {
  const host = url.hostname.toLowerCase();
  if (host !== "arxiv.org" && host !== "www.arxiv.org") return null;
  const id = arxivIdOf(url);
  return id ? new URL(`/html/${id}`, "https://ar5iv.labs.arxiv.org") : null;
}

/** Honors the page's charset (Chinese sites still send GBK). @param {Uint8Array} bytes @param {string} contentType */
function decodeText(bytes, contentType) {
  let label = /charset=([\w-]+)/i.exec(contentType || "")?.[1] || "";
  if (!label) {
    const head = new TextDecoder("latin1").decode(bytes.subarray(0, 4096));
    label = /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1] || "";
  }
  try {
    return new TextDecoder(label || "utf-8").decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

/** @param {Response} response @param {number} capBytes */
export async function readResponseBytes(response, capBytes) {
  const tooLarge = () => new Error(`The response is larger than the ${formatMb(capBytes)} limit.`);
  const length = Number(response.headers.get("content-length") || 0);
  if (Number.isFinite(length) && length > capBytes) throw tooLarge();
  if (!response.body?.getReader) {
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > capBytes) throw tooLarge();
    return new Uint8Array(buffer);
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > capBytes) {
      await reader.cancel().catch(() => {});
      throw tooLarge();
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/** @param {URL} url @param {string} contentType @param {Uint8Array} bytes */
export function isPdfResponse(url, contentType, bytes) {
  if (/application\/pdf/i.test(contentType || "")) return true;
  if (/\.pdf(?:$|[?#])/i.test(url.pathname)) return true;
  return bytes?.byteLength >= 4 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes.byteLength <= MAX_PDF_BYTES;
}

/** @param {unknown} rawUrl */
export function normalizeInputUrl(rawUrl) {
  const value = String(rawUrl || "").trim();
  if (!value) throw new UrlImportError("Enter a URL first.", "empty_input");
  let url;
  try {
    url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
  } catch {
    throw new UrlImportError("That doesn't look like a web address.", "bad_url");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new UrlImportError("Only http and https URLs can be opened.", "bad_url");
  return url;
}

/** @param {string | null | undefined} value */
export function safeUrl(value) {
  try {
    return value ? new URL(value) : null;
  } catch {
    return null;
  }
}

/** @param {URL} url */
export function titleFromUrl(url) {
  let last = url.pathname.split("/").filter(Boolean).pop() || url.hostname;
  try { last = decodeURIComponent(last); } catch {}
  return last.replace(/[-_]+/g, " ");
}

/** @param {number} bytes */
function formatMb(bytes) {
  return `${Math.round(bytes / 1024 / 1024)} MB`;
}

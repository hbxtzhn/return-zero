import { MAX_PDF_BYTES } from "../../core/pdf-shared.js";
import { TAGS_NAMESPACE, normalizeTags } from "../../core/hole/tags.js";
import { createHoleFromMarkdown } from "../transport/direct-host.js";
import { extractArticle } from "./article.js";
import { ingestPdfToStoredHole } from "./pdf.js";
import {
  PASTE_TEXT_HINT, URL_FETCH_CAP_BYTES, UrlImportError, VIDEO_UNSUPPORTED, articleFromPage, arxivIdOf, asImportError, isPdfResponse,
  isVideoUrl, normalizeInputUrl, preferredHtmlUrl, readResponseBytes, safeUrl, stageArticleImages, titleFromUrl, useSavedImages,
} from "./web-page.js";

export { PASTE_TEXT_HINT, UrlImportError, VIDEO_UNSUPPORTED, readResponseBytes };

/** @typedef {import("./web-page.js").Fetched} Fetched */

/**
 * Fetch a URL and store it as a new document.
 *
 * Server mode passes `serverFetch` (GET /api/fetch with the admin key): every
 * request goes through the server, article images are saved as document
 * assets, and the browser never tries the site directly. Local mode fetches
 * from the browser,
 * and for arXiv falls back to the paper's PDF (arxiv.org/pdf allows
 * cross-origin reads).
 *
 * @param {{
 *   rawUrl: string,
 *   store: any,
 *   title?: string,
 *   serverFetch?: ((url: URL, options: { capBytes: number }) => Promise<Fetched>) | null,
 *   tags?: string[],
 *   onProgress?: ((progress: any) => void) | null,
 * }} options
 */
export async function openUrlToStoredHole({ rawUrl, store, title = "", serverFetch = null, tags = [], onProgress = null }) {
  const inputUrl = normalizeInputUrl(rawUrl);
  if (isVideoUrl(inputUrl)) throw new UrlImportError(VIDEO_UNSUPPORTED, "unsupported");
  const preferred = preferredHtmlUrl(inputUrl) || inputUrl;
  const arxivId = arxivIdOf(inputUrl);

  /** @type {Fetched} */
  let fetched;
  try {
    fetched = serverFetch
      ? await fetchThroughServer(preferred, { serverFetch, onProgress })
      : await fetchFromBrowser(preferred, { onProgress });
  } catch (error) {
    // arXiv: the HTML rendering is missing or unreachable; the PDF is not.
    if (!arxivId) throw asImportError(error);
    const pdfUrl = new URL(`/pdf/${arxivId}`, "https://arxiv.org");
    onProgress?.({ phase: "fetch", url: pdfUrl.href, via: serverFetch ? "server" : "direct" });
    try {
      fetched = serverFetch
        ? await serverFetch(pdfUrl, { capBytes: MAX_PDF_BYTES })
        : await fetchUrl(pdfUrl, { capBytes: MAX_PDF_BYTES, via: "direct" });
    } catch {
      throw asImportError(error);
    }
  }

  if (isPdfResponse(fetched.url, fetched.contentType, fetched.bytes)) {
    const { hole, result } = await ingestPdfToStoredHole({
      source: fetched.bytes,
      store,
      title: title || titleFromUrl(inputUrl),
      baseUrl: fetched.url.href,
      onProgress,
    });
    if (tags.length) await saveWithTags(store, hole, tags);
    return { hole, result: { ...result, url: fetched.url.href, via: fetched.via } };
  }

  const article = await articleFromPage(fetched, inputUrl, (html, pageUrl) => {
    onProgress?.({ phase: "extract", url: pageUrl.href });
    return extractArticle(html, pageUrl);
  });
  const holeTitle = title || article.title;
  const { names, ingestId } = await stageArticleImages(serverFetch ? article.images : [], { serverFetch, store, onProgress });

  const hole = createHoleFromMarkdown({ title: holeTitle, markdown: useSavedImages(article.markdown, names), baseUrl: fetched.url.href });
  applyTags(hole, tags);
  let adopted = false;
  try {
    await store.saveHole(hole);
    if (ingestId) {
      await store.adoptStagedAssets(hole.hole_id, ingestId);
      adopted = true;
    }
  } finally {
    if (ingestId && !adopted) await store.discardStaging?.(ingestId).catch(() => {});
  }
  return { hole, result: { title: holeTitle, url: fetched.url.href, via: fetched.via, images: names.size } };
}

/**
 * GET /api/fetch with the admin key.
 * @param {() => Record<string, string>} authHeaders
 * @param {(input: string, init?: RequestInit) => Promise<Response>} [fetchImpl]
 */
export function createServerFetch(authHeaders, fetchImpl = (input, init) => fetch(input, init)) {
  /** @param {URL} url @param {{ capBytes: number, signal?: AbortSignal, githubHeader?: boolean }} options @returns {Promise<Fetched>} */
  return async function serverFetch(url, { capBytes, signal, githubHeader = false }) {
    let response;
    try {
      const suffix = githubHeader ? "&githubHeader=1" : "";
      response = await fetchImpl(`/api/fetch?url=${encodeURIComponent(url.href)}${suffix}`, { headers: authHeaders(), cache: "no-store", signal });
    } catch {
      throw new UrlImportError(`Couldn't reach the server. Check your connection and try again.`, "network");
    }
    if (!response.ok) {
      let message = `The server answered ${response.status}.`;
      let code = String(response.status);
      try {
        const body = await response.json();
        if (body?.error?.message) message = body.error.message;
        if (body?.error?.code) code = body.error.code;
      } catch {}
      throw Object.assign(new Error(message), {
        status: response.status,
        code,
        upstreamStatus: Number(response.headers.get("x-rabbithole-upstream-status") || 0),
      });
    }
    const finalUrl = safeUrl(response.headers.get("x-rabbithole-final-url")) || url;
    const contentType = response.headers.get("content-type") || "";
    const isPdf = /application\/pdf/i.test(contentType) || /\.pdf$/i.test(finalUrl.pathname);
    const bytes = await readResponseBytes(response, isPdf ? Math.max(capBytes, MAX_PDF_BYTES) : capBytes);
    return { bytes, contentType, url: finalUrl, via: "server" };
  };
}

/** @param {URL} url @param {{ serverFetch: any, onProgress: any }} options */
async function fetchThroughServer(url, { serverFetch, onProgress }) {
  onProgress?.({ phase: "fetch", url: url.href, via: "server" });
  return serverFetch(url, { capBytes: URL_FETCH_CAP_BYTES });
}

/** @param {URL} url @param {{ onProgress: any }} options */
async function fetchFromBrowser(url, { onProgress }) {
  onProgress?.({ phase: "fetch", url: url.href, via: "direct" });
  try {
    return await fetchUrl(url, { capBytes: URL_FETCH_CAP_BYTES, via: "direct" });
  } catch (directError) {
    const status = statusOf(directError);
    if (status) throw directError;
    throw new UrlImportError(`This site can't be read from inside the browser. ${PASTE_TEXT_HINT}`, "cors");
  }
}

/** @param {URL} url @param {{ capBytes: number, via: string, finalUrl?: URL | null }} options @returns {Promise<Fetched>} */
async function fetchUrl(url, { capBytes, via, finalUrl = null }) {
  const response = await fetch(url.href, {
    method: "GET",
    credentials: "omit",
    headers: { Accept: "text/html,application/pdf;q=0.9,text/plain;q=0.5,*/*;q=0.1" },
  });
  if (!response.ok) {
    throw Object.assign(new Error(`HTTP ${response.status} ${response.statusText}`.trim()), { status: response.status, upstreamStatus: response.status });
  }
  const contentType = response.headers.get("content-type") || "";
  const limit = /application\/pdf/i.test(contentType) || /\.pdf(?:$|[?#])/i.test(url.pathname) ? MAX_PDF_BYTES : capBytes;
  const bytes = await readResponseBytes(response, limit);
  return { bytes, contentType, url: finalUrl || responseUrl(response, url), via };
}

/** @param {any} hole @param {string[]} tags */
function applyTags(hole, tags) {
  const wanted = normalizeTags(tags);
  if (!wanted.length) return false;
  const root = hole.nodes.find((/** @type {any} */ node) => node.id === hole.root_id) || hole.nodes[0];
  const extensions = { ...(root.extensions || {}) };
  extensions[TAGS_NAMESPACE] = normalizeTags([...(Array.isArray(extensions[TAGS_NAMESPACE]) ? extensions[TAGS_NAMESPACE] : []), ...wanted]);
  root.extensions = extensions;
  return true;
}

/** PDF imports save inside the PDF pipeline; tags go on afterwards. @param {any} store @param {any} hole @param {string[]} tags */
async function saveWithTags(store, hole, tags) {
  if (store.commitEdit && (!store.owner || store.owner === "server")) {
    await store.commitEdit(hole.hole_id, current => current && applyTags(current, tags)
      ? { ...current, updated_at: new Date().toISOString() } : null, { keepView: true });
    return;
  }
  const stored = (await store.loadHole(hole.hole_id)) || hole;
  if (applyTags(stored, tags)) await store.saveHole(stored);
}

/** @param {unknown} error */
function statusOf(error) {
  const status = Number(/** @type {any} */ (error)?.status || 0);
  return Number.isFinite(status) ? status : 0;
}

/** @param {Response} response @param {URL} fallback */
function responseUrl(response, fallback) {
  return safeUrl(response.url) || fallback;
}

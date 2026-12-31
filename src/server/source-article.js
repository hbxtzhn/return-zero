import { marked } from "marked";
import { absoluteHttpUrl } from "../web/ingest/article.js";
import {
  URL_FETCH_CAP_BYTES, UrlImportError, articleFromPage, asImportError, isPdfResponse, isVideoUrl,
  preferredHtmlUrl, readResponseBytes, stageArticleImages, useSavedImages,
} from "../web/ingest/web-page.js";
import { AgentApiError, MAX_MARKDOWN_CHARS } from "./agent-api.js";
import { FINAL_URL_HEADER, PageFetchError, UPSTREAM_STATUS_HEADER } from "./fetch-page.js";

/*
 * Whether import_link gets the original from the page or a link reader,
 * save its images under the same rules as an import in the browser.
 */

export const IMAGES_TIMEOUT_MS = 40_000;

/**
 * @typedef {{ title: string, markdown: string, baseUrl: string, ingestId: string }} SourceArticle
 *   `ingestId` names the staged images, or is empty.
 */

/**
 * @param {{
 *   fetchPage: ReturnType<typeof import("./fetch-page.js").createPageFetcher>,
 *   storage: any,
 *   extractArticle?: ((html: string, pageUrl: URL, options?: { signal?: AbortSignal | null }) => Promise<import("../web/ingest/article.js").Article>) | null,
 *   imagesTimeoutMs?: number,
 * }} options
 */
export function createSourceReader({ fetchPage, storage, extractArticle = null, imagesTimeoutMs = IMAGES_TIMEOUT_MS }) {
  /**
   * @param {{ url: URL, original?: { title: string, text: string } }} input @param {AbortSignal | null} [signal]
   * @returns {Promise<SourceArticle>}
   */
  return async function readSource({ url, original }, signal = null) {
    try {
      const article = original ? fromText(original, url) : await fromPage(url, signal);

      const imagesOver = AbortSignal.timeout(imagesTimeoutMs);
      const { names, ingestId } = await stageArticleImages(article.images, {
        serverFetch: fetchBytes, store: storage, signal: signal ? AbortSignal.any([signal, imagesOver]) : imagesOver,
      });
      if (signal?.aborted) {
        if (ingestId) await storage.discardStaging(ingestId).catch(() => {});
        throw new UrlImportError("Cancelled.", "cancelled");
      }
      return { title: article.title, markdown: article.withImages(names), baseUrl: article.baseUrl, ingestId };
    } catch (error) {
      if (!(error instanceof UrlImportError)) throw error;
      // Never try another reader for a page kept for members.
      const relay = "pdf" in error || (!error.members && ["blocked", "empty", "upstream_status"].includes(error.code));
      throw new AgentApiError(error.code, relay);
    }
  };

  /** @param {URL} url @param {AbortSignal | null} signal */
  async function fromPage(url, signal) {
    const extract = extractArticle;
    if (isVideoUrl(url) || !extract) throw new AgentApiError("unsupported");
    let fetched;
    try {
      fetched = await fetchBytes(preferredHtmlUrl(url) || url, { capBytes: URL_FETCH_CAP_BYTES, signal, page: true });
    } catch (error) {
      throw asImportError(error);
    }
    if (isPdfResponse(fetched.url, fetched.contentType, fetched.bytes)) throw pdfUnsupported();
    const { title, markdown, images } = await articleFromPage(fetched, url, (html, pageUrl) => extract(html, pageUrl, { signal }));
    if (markdown.length > MAX_MARKDOWN_CHARS) {
      throw new UrlImportError(`The article is longer than ${MAX_MARKDOWN_CHARS} characters.`, "too_large");
    }
    return {
      title, markdown, images, baseUrl: fetched.url.href,
      withImages: (/** @type {Map<string, string>} */ names) => useSavedImages(markdown, names),
    };
  }

  /** @param {URL} url @param {{ capBytes: number, signal?: AbortSignal | null, page?: boolean }} options */
  async function fetchBytes(url, { capBytes, signal = null, page = false }) {
    try {
      const response = await fetchPage(url.href, { signal });
      const finalUrl = new URL(response.headers.get(FINAL_URL_HEADER) || url.href);
      const contentType = response.headers.get("content-type") || "";
      if (page && isPdfResponse(finalUrl, contentType, new Uint8Array(0))) {
        await response.body?.cancel().catch(() => {});
        throw pdfUnsupported();
      }
      return { bytes: await readResponseBytes(response, capBytes), contentType, url: finalUrl, via: "server" };
    } catch (error) {
      if (error instanceof PageFetchError) {
        // Only a refusal carries a status worth explaining; an oversized page answered 200.
        const upstreamStatus = error.code === "upstream_status" ? Number(error.headers[UPSTREAM_STATUS_HEADER] || 0) : 0;
        throw Object.assign(error, { upstreamStatus });
      }
      if (error instanceof UrlImportError || (error instanceof Error && /larger than/.test(error.message))) throw error;
      // The connection ended while the body was still arriving.
      if (signal?.aborted) throw new PageFetchError(499, "Cancelled.", "cancelled");
      if (/** @type {any} */ (error)?.name === "TimeoutError") throw new PageFetchError(504, "The site took too long to send the page.", "timeout");
      throw new PageFetchError(502, `The connection to ${url.hostname} was lost.`, "unreachable");
    }
  }
}

/** Keep the reader's original; only its image addresses change. @param {{title: string, text: string}} original @param {URL} url */
function fromText({ title, text: markdown }, url) {
  /** @type {Array<{ raw: string, href: string, text: string, address: string }>} */
  const found = [];
  const tokens = marked.lexer(markdown);
  void marked.walkTokens(tokens, (token) => {
    if (token.type !== "image") return;
    const address = absoluteHttpUrl(token.href, url);
    if (address) found.push({ raw: token.raw, href: token.href, text: token.text, address });
  });
  return {
    title,
    images: [...new Set(found.map((image) => image.address))],
    baseUrl: url.href,
    withImages: (/** @type {Map<string, string>} */ names) => {
      let text = markdown;
      for (const { raw, href, text: alt, address } of found) {
        const name = names.get(address);
        if (!name) continue;
        const at = raw.lastIndexOf(href);
        const saved = at < 0 ? `![${alt}](asset:${name})` : `${raw.slice(0, at)}asset:${name}${raw.slice(at + href.length)}`;
        text = text.split(raw).join(saved);
      }
      return text;
    },
  };
}

function pdfUnsupported() {
  return Object.assign(new UrlImportError("PDF needs another reader.", "unsupported"), { pdf: true });
}

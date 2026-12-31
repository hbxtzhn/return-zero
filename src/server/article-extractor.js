import { Worker } from "node:worker_threads";
import { PASTE_TEXT_HINT, UrlImportError } from "../web/ingest/web-page.js";

export const EXTRACT_TIMEOUT_MS = 20_000;
const MAX_HEAP_MB = 512;

/** One page at a time: several large ones together could use up a small server. @type {Promise<unknown>} */
let reading = Promise.resolve();

/**
 * Extracts an article in a thread of its own, so a huge page neither holds up
 * other requests nor takes the server's memory with it.
 * @param {string} html @param {URL} pageUrl @param {{ timeoutMs?: number, signal?: AbortSignal | null }} [options]
 * @returns {Promise<import("../web/ingest/article.js").Article>}
 */
export function extractArticleInWorker(html, pageUrl, { timeoutMs = EXTRACT_TIMEOUT_MS, signal = null } = {}) {
  const cancelled = () => new UrlImportError("Cancelled.", "cancelled");
  const run = reading.then(() => {
    if (signal?.aborted) throw cancelled();
    return extractOnce(html, pageUrl, timeoutMs);
  });
  reading = run.catch(() => {});
  if (!signal) return run;
  // Someone who gives up does not wait for the pages ahead.
  return new Promise((resolve, reject) => {
    const stop = () => reject(cancelled());
    signal.addEventListener("abort", stop, { once: true });
    run.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

/** @param {string} html @param {URL} pageUrl @param {number} timeoutMs @returns {Promise<import("../web/ingest/article.js").Article>} */
function extractOnce(html, pageUrl, timeoutMs) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./article-worker.js", import.meta.url), {
      workerData: { html, url: pageUrl.href },
      resourceLimits: { maxOldGenerationSizeMb: MAX_HEAP_MB },
    });
    const tooLarge = () => new UrlImportError("The page is too large for this server to read.", "too_large");
    const timer = setTimeout(() => {
      reject(tooLarge());
      void worker.terminate();
    }, timeoutMs);
    worker.once("message", (article) => {
      resolve(article);
      void worker.terminate();
    });
    worker.once("error", (error) => {
      if (/** @type {any} */ (error)?.code === "ERR_WORKER_OUT_OF_MEMORY") reject(tooLarge());
      // Broken characters or endless nesting can defeat the parser; that is the page's fault, not the server's.
      else if (error instanceof RangeError) reject(new UrlImportError(`This page couldn't be read. ${PASTE_TEXT_HINT}`, "unsupported"));
      else reject(error);
    });
    worker.once("exit", () => {
      clearTimeout(timer);
      reject(new Error("The article worker ended without an answer."));
    });
  });
}

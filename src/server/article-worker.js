import { parentPort, workerData } from "node:worker_threads";
import { JSDOM } from "jsdom";

/*
 * Reads one page's article and ends. The extractor is the browser's own; jsdom
 * stands in for the two DOM names it uses, in this thread only. A parsed page
 * has no window, so its scripts never run and nothing is loaded.
 */

const { window } = new JSDOM("");
Object.assign(globalThis, { DOMParser: window.DOMParser, Node: window.Node });

const { extractArticle } = await import("../web/ingest/article.js");
parentPort?.postMessage(extractArticle(workerData.html, new URL(workerData.url)));

import { lookup } from "node:dns/promises";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { extractArticleInWorker } from "../../src/server/article-extractor.js";
import { createHandler } from "../../src/server/handler.js";
import { createNodeServer, createStaticFiles } from "../../src/server/node-adapter.js";
import { pageTransport } from "../../src/server/node-page-transport.js";
import { createFsStorage } from "../../src/server/storage.js";
import { loadServerConfig } from "../../src/server/config.js";
import { ensureWebDist } from "./build.mjs";

const ROOT = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
const WEB_DIST = path.join(ROOT, "web/dist");

// Placeholders only: tests never see a real credential.
export const TEST_ADMIN_KEY = "test-admin-key-0123456789";
export const TEST_LLM_KEY = "test-upstream-key-abcdef";
export const TEST_MODEL = "test/chat-model";
export const TEST_TRANSCRIBE_MODEL = "test/vision-model";

/** Server-sent chunks in the OpenAI streaming shape. @param {string[]} chunks */
export function sseBody(chunks) {
  return chunks.map((content) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`).join("") + "data: [DONE]\n\n";
}

/**
 * A local stand-in for the provider. Records what it receives; replies with
 * queued streams (or a default) a chunk at a time.
 * @param {{ chunkDelayMs?: number }} [options]
 */
export async function startMockUpstream({ chunkDelayMs = 0 } = {}) {
  /** @type {Array<{ headers: import("node:http").IncomingHttpHeaders, body: any, url: string }>} */
  const calls = [];
  /** @type {string[][]} */
  const streams = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    let body = null;
    try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch {}
    calls.push({ headers: req.headers, body, url: req.url || "" });
    const parts = streams.shift() || ["# Mock answer\n\n", "Streamed from the mock upstream."];
    res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store" });
    for (const part of sseBody(parts).split(/(?<=\n\n)/)) {
      res.write(part);
      if (chunkDelayMs) await new Promise((resolve) => setTimeout(resolve, chunkDelayMs));
    }
    res.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(undefined)));
  const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    calls,
    streams,
    close: () => new Promise((resolve) => server.close(() => resolve(undefined))),
  };
}

export async function ensureBuiltWebDist() {
  try {
    await fs.access(path.join(WEB_DIST, "index.html"));
  } catch {
    ensureWebDist();
  }
}

/**
 * Starts the real server stack (config → storage → handler → node adapter)
 * on a free localhost port.
 * @param {{ dataDir?: string, env?: Record<string, string>, now?: () => number, upstreamFetch?: typeof fetch }} [options]
 */
export async function startServerHost({ dataDir, env = {}, now, upstreamFetch } = {}) {
  await ensureBuiltWebDist();
  const dir = dataDir || await fs.mkdtemp(path.join(os.tmpdir(), "rabbithole-server-"));
  const config = loadServerConfig({
    ADMIN_KEY: TEST_ADMIN_KEY,
    LLM_API_KEY: TEST_LLM_KEY,
    LLM_MODEL: TEST_MODEL,
    LLM_TRANSCRIBE_MODEL: TEST_TRANSCRIBE_MODEL,
    RABBITHOLE_DIR: dir,
    ...env,
  });
  const storage = createFsStorage({ dir: config.dataDir });
  const handler = createHandler({
    storage,
    config,
    staticFiles: createStaticFiles(WEB_DIST),
    // As bin/web-server.js does. Tests only ever name 127.0.0.1 or localhost.
    resolveHost: async (hostname) => (await lookup(hostname, { all: true, verbatim: true })).map((entry) => entry.address),
    pageTransport,
    extractArticle: extractArticleInWorker,
    ...(now ? { now } : {}),
    ...(upstreamFetch ? { upstreamFetch } : {}),
    log: (message) => process.stderr.write(`[server-under-test] ${message}\n`),
  });
  const server = createNodeServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(undefined)));
  const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    dataDir: dir,
    storage,
    close: () => new Promise((resolve) => {
      server.closeAllConnections?.();
      server.close(() => resolve(undefined));
    }),
  };
}

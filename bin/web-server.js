#!/usr/bin/env node
// Self-hosted Return Zero: the static web app, document storage, and a model
// proxy behind one admin key. Configuration comes from the environment only;
// see docs/deploy.md.
import { lookup } from "node:dns/promises";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { extractArticleInWorker } from "../src/server/article-extractor.js";
import { loadServerConfig } from "../src/server/config.js";
import { createHandler } from "../src/server/handler.js";
import { createNodeServer, createStaticFiles } from "../src/server/node-adapter.js";
import { pageTransport } from "../src/server/node-page-transport.js";
import { createShutdown } from "../src/server/shutdown.js";
import { createFsStorage } from "../src/server/storage.js";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const log = (message) => process.stderr.write(`[rabbithole-server ${new Date().toISOString()}] ${message}\n`);

let config;
try {
  config = loadServerConfig(process.argv.includes("--local") ? { ...process.env, RETURN_ZERO_LOCAL: "1" } : process.env);
} catch (error) {
  log(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
if (config.localOnly) log("Local editing is enabled without a password. Do not proxy this port.");
if (config.fetchAllowPrivate) log("FETCH_ALLOW_PRIVATE_ADDRESSES=1: page fetches may reach private and loopback addresses. Use this only for tests.");
if (!config.llmApiKey || !config.llmModel) log("LLM_API_KEY or LLM_MODEL is not set: documents are served, model calls are disabled.");

const storage = createFsStorage({ dir: config.dataDir });
const webDist = path.join(rootDir, "web", "dist");
const handler = createHandler({
  storage,
  config,
  version: (await readFile(path.join(webDist, "version.txt"), "utf8").catch(() => "")).trim() || "dev",
  staticFiles: createStaticFiles(webDist),
  resolveHost: async (hostname) => (await lookup(hostname, { all: true, verbatim: true })).map((entry) => entry.address),
  pageTransport,
  extractArticle: extractArticleInWorker,
  log,
});
const server = createNodeServer(handler, { log });
server.listen(config.port, config.host, () => {
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : config.port;
  log(`listening on http://${config.host}:${port} (data: ${config.dataDir})`);
});

const shutdown = createShutdown(server, log);
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, shutdown);

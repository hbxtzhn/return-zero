/** @protects import_link and its source reader: original text and images, redirects, limits, private address refusal, and bounded waiting. */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import { extractArticleInWorker } from "../../src/server/article-extractor.js";
import { createPageFetcher } from "../../src/server/fetch-page.js";
import { createSourceReader } from "../../src/server/source-article.js";
import { connectMcp } from "../support/mcp-client.mjs";
import { startServerHost } from "../support/server-host.mjs";

const AGENT_TOKEN = "test-agent-".repeat(4);
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const LONG = "This paragraph is long enough that a reader-mode extractor treats the page as an article rather than navigation chrome, and it keeps going for a while so the character threshold is met comfortably.";
const HTML = "text/html; charset=utf-8";

/** @type {string[]} */
const visits = [];
let shortened = false;
const site = http.createServer((req, res) => {
  const address = String(req.url);
  visits.push(address);
  /** @param {number} status @param {string} type @param {string | Buffer} body @param {Record<string, string>} [headers] */
  const send = (status, type, body, headers = {}) => {
    res.writeHead(status, { "Content-Type": type, ...headers });
    res.end(body);
  };
  switch (address) {
    case "/blog": return send(200, HTML, blogPage());
    case "/moved": return send(302, "text/plain", "", { Location: "/blog" });
    case "/spa": return send(200, HTML, "<html><head><title>App</title></head><body><div id=\"root\"></div></body></html>");
    case "/blocked": return send(403, HTML, "Forbidden");
    case "/members-only": return send(302, "text/plain", "", { Location: "/account/login" });
    case "/account/login": return send(200, HTML, `<html><body><p>${LONG}</p></body></html>`);
    case "/broken": return send(500, HTML, "Oops");
    case "/paper": return send(200, "application/pdf", "%PDF-1.7");
    case "/unnamed-paper": return send(200, "application/octet-stream", "%PDF-1.7");
    case "/huge": return send(200, HTML, shortened ? blogPage() : `<html><body><article><h1>Huge</h1>${`<p>${LONG}</p>`.repeat(1100)}</article></body></html>`);
    case "/img/one.png": return send(200, "image/png", PNG);
    case "/img/never.png": return undefined;
    default: return send(404, "text/plain", "not found");
  }
});
await new Promise((resolve) => site.listen(0, "127.0.0.1", () => resolve(undefined)));

// The fixture site lives on 127.0.0.1, which only the test override may fetch.
const host = await startServerHost({ env: { AGENT_TOKEN, FETCH_ALLOW_PRIVATE_ADDRESSES: "1" } });
const agent = await connectMcp(host.baseUrl, AGENT_TOKEN);
const port = String(/** @type {import("node:net").AddressInfo} */ (site.address()).port);
const SITE = Object.assign(new URL(host.baseUrl), { port }).origin;

const readSource = createSourceReader({
  fetchPage: createPageFetcher({ allowPrivateAddresses: true }), storage: host.storage, extractArticle: extractArticleInWorker,
});

try {
  await verifyPage();
  await verifyRelayImages();
  await verifyFailures();
  await verifyWaitingEnds();
  console.log("MCP source import verification passed");
} finally {
  await agent.close();
  await host.close();
  site.closeAllConnections?.();
  await new Promise((resolve) => site.close(() => resolve(undefined)));
  await fs.rm(host.dataDir, { recursive: true, force: true });
}

async function verifyPage() {
  const answer = await agent.done("import_link", { url: `${SITE}/moved`, tags: ["接口"] });
  assert.match(answer, /《Designing idempotent APIs》/);
  assert.match(answer, /原文开头：Clients retry\. This paragraph is long enough/);
  const characters = Number(/(\d+) 字/.exec(answer)?.[1]);
  assert.ok(characters > LONG.length * 3 && characters < LONG.length * 4);
  const id = new URL(String(answer.split("\n").at(1))).pathname.slice(1);
  const card = (await host.storage.loadHole(id)).nodes.at(0);
  assert.deepEqual(card.extensions.tags, ["待学习", "接口"]);
  assert.match(card.markdown, /!\[Timeline\]\(asset:web-image-001\.png\)/);
  assert.ok(card.markdown.includes(`![Lost](${SITE}/img/gone.png)`), "a failed image keeps its address");
  assert.deepEqual(Buffer.from(await host.storage.getAsset(id, "web-image-001.png")), PNG);
  assert.equal(card.base_url, `${SITE}/blog`, "the address after redirects");
  assert.equal(card.extensions.study, undefined, "an original can be cited; an explanation cannot");
  const named = await agent.done("import_link", { url: `${SITE}/blog`, title: "自己起的名字" });
  assert.match(named, /《自己起的名字》/);
}

async function verifyRelayImages() {
  const before = visits.length;
  const markdown = [
    "```sh\n# not a title\n```",
    "# 帖子标题",
    "正文  保留  空格。",
    "![图](/img/one.png \"说明\")",
    `[![链接图](${SITE}/img/one.png)](${SITE}/post)`,
    "![丢失](/img/gone.png)",
  ].join("\n\n");
  const article = await readSource({ url: new URL("/post", SITE), original: { title: "读取器标题", text: markdown } });
  assert.equal(article.title, "读取器标题");
  assert.deepEqual(visits.slice(before).sort(), ["/img/gone.png", "/img/one.png"], "only images are downloaded, each once");
  assert.equal(article.markdown, markdown
    .replace("/img/one.png \"说明\"", "asset:web-image-001.png \"说明\"")
    .replace(`${SITE}/img/one.png`, "asset:web-image-001.png"), "only saved image addresses change");
  assert.equal(article.baseUrl, `${SITE}/post`);
  await host.storage.discardStaging(article.ingestId);
}

async function verifyFailures() {
  const count = (await host.storage.listHoles()).length;
  /** @type {Array<[string, string, boolean]>} */
  const cases = [
    ["/blocked", "blocked", true], ["/members-only", "blocked", false], ["/spa", "empty", true],
    ["/missing", "not_found", false], ["/broken", "upstream_status", true],
    ["/paper", "unsupported", true], ["/unnamed-paper", "unsupported", true],
    ["//www.bilibili.com/video/BV1xx411c7mD", "unsupported", false], ["/huge", "too_large", false],
  ];
  for (const [path, code, relay] of cases) {
    await assert.rejects(readSource({ url: new URL(path, SITE) }), { code, relay }, path);
  }
  const failed = await agent.call("import_link", { url: `${SITE}/huge` });
  assert.ok(failed.isError);
  assert.match(failed.text, /文章太长/);
  assert.equal((await host.storage.listHoles()).length, count, "a failed import leaves no document");
  shortened = true;
  assert.match(await agent.done("import_link", { url: `${SITE}/huge` }), /已整篇/, "the same link can be tried again");

  const guarded = createSourceReader({ fetchPage: createPageFetcher(), storage: host.storage, extractArticle: extractArticleInWorker });
  const before = visits.length;
  await assert.rejects(guarded({ url: new URL("/blog", SITE) }), { code: "blocked_address", relay: false });
  const text = "![图](/img/one.png)";
  const image = await guarded({ url: new URL("/post", SITE), original: { title: "图", text } });
  assert.equal(image.markdown, text);
  assert.equal(visits.length, before, "neither a page nor an image can reach the private network");
}

async function verifyWaitingEnds() {
  const readSource = createSourceReader({
    fetchPage: createPageFetcher({ allowPrivateAddresses: true }), storage: host.storage, imagesTimeoutMs: 300,
  });
  const from = performance.now();
  const article = await readSource({ url: new URL("/post", SITE), original: { title: "图", text: "![快](/img/one.png)\n\n![慢](/img/never.png)" } });
  assert.ok(performance.now() - from < 5000, "a silent image host does not hold the import");
  assert.equal(article.markdown, "![快](asset:web-image-001.png)\n\n![慢](/img/never.png)");
  await host.storage.discardStaging(article.ingestId);

  await assert.rejects(extractArticleInWorker("<p>x</p>", new URL(SITE), { timeoutMs: 1 }), { code: "too_large" });
  await assert.rejects(extractArticleInWorker(`<p>${"\uDC00".repeat(9)}</p>`, new URL(SITE)), { code: "unsupported" }, "a page that breaks the parser is refused, not a server error");
}

function blogPage() {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Designing idempotent APIs | Fixture</title>
  <meta property="og:title" content="Designing idempotent APIs"><meta property="og:site_name" content="Fixture"></head><body>
  <nav><a href="/">Home</a></nav>
  <main><article><h1>Designing idempotent APIs</h1>
    <p>Clients retry. ${LONG}</p>
    <p><img src="/img/one.png" alt="Timeline"></p>
    <p>Servers answer. ${LONG}</p>
    <p><img src="/img/gone.png" alt="Lost"></p>
    <p>Both agree. ${LONG}</p>
  </article></main></body></html>`;
}

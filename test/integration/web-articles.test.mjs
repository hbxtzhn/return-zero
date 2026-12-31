/** @protects web article import on the self-hosted server: pages go through /api/fetch (never directly from the browser), Readability + the Markdown walker keep code, lists, tables and WeChat lazy images, article images become document assets, and blocked, login-walled, script-only and video links end in clear copy. */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { chromium } from "playwright";
import { TEST_ADMIN_KEY, startMockUpstream, startServerHost } from "../support/server-host.mjs";
import { ROOT } from "../support/web-app-harness.mjs";

const SHOTS = process.env.RABBITHOLE_SHOTS_DIR || path.join(ROOT, "test-artifacts", "web-articles");
await fs.mkdir(SHOTS, { recursive: true });

// 1×1 PNG and a JPEG-shaped body: real image types, tiny payloads.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1), Buffer.from([0xff, 0xd9])]);

const LONG = "This paragraph is long enough that a reader-mode extractor treats the page as an article rather than navigation chrome, and it keeps going for a while so the character threshold is met comfortably.";

const site = http.createServer((req, res) => {
  const url = new URL(req.url || "/", "http://fixture");
  const send = (status, type, body, headers = {}) => {
    res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", ...headers });
    res.end(body);
  };
  switch (url.pathname) {
    case "/wechat": return send(200, "text/html; charset=utf-8", wechatPage());
    case "/blog": return send(200, "text/html; charset=utf-8", blogPage());
    case "/gbk": return send(200, "text/html; charset=gbk", Buffer.concat([Buffer.from(`<html><head><title>GBK</title></head><body><article><h1>GBK page</h1><p>${LONG}</p><p>`), Buffer.from([0xd6, 0xd0, 0xce, 0xc4]), Buffer.from(`</p></article></body></html>`)]));
    case "/spa": return send(200, "text/html; charset=utf-8", `<!doctype html><html><head><title>App</title></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>`);
    case "/blocked": return send(403, "text/html; charset=utf-8", "<html><body>Forbidden</body></html>");
    case "/members-only": return send(302, "text/plain", "", { Location: "/account/login?next=%2Fmembers-only" });
    case "/account/login": return send(200, "text/html; charset=utf-8", `<html><body><form><input name="user"></form><p>${LONG}</p></body></html>`);
    case "/img/one.png": return send(200, "image/png", PNG);
    case "/img/two.jpg": return send(200, "image/jpeg", JPEG);
    case "/img/three": return send(200, "application/octet-stream", PNG);
    case "/img/gone.png": return send(404, "text/plain", "missing");
    default: return send(404, "text/plain", "not found");
  }
});
await new Promise((resolve) => site.listen(0, "127.0.0.1", () => resolve(undefined)));
const SITE = `http://127.0.0.1:${/** @type {import("node:net").AddressInfo} */ (site.address()).port}`;

const upstream = await startMockUpstream();
// The fixture site lives on 127.0.0.1, which /api/fetch refuses unless the
// test-only override is on.
const host = await startServerHost({ env: { LLM_BASE_URL: upstream.baseUrl, FETCH_ALLOW_PRIVATE_ADDRESSES: "1" } });
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "en-US" });
await context.addInitScript((key) => localStorage.setItem("rh-admin-key", key), TEST_ADMIN_KEY);
const page = await context.newPage();
/** @type {string[]} */
const directToSite = [];
// Images left at their original address render from the site; documents never load that way.
page.on("request", (request) => { if (request.url().startsWith(SITE) && request.resourceType() !== "image") directToSite.push(request.url()); });
/** @type {string[]} */
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));

try {
  await verifyWeChatArticle();
  await verifyBlogArticle();
  await verifyCharset();
  await verifyFailureCopy();
  assert.deepEqual(directToSite, [], "server mode never fetches the site from the browser");
  assert.deepEqual(errors, []);
  console.log("web article import verification passed");
} finally {
  await browser.close();
  await host.close();
  await upstream.close();
  await new Promise((resolve) => site.close(() => resolve(undefined)));
}

/** @param {string} url */
async function importUrl(url) {
  await page.goto(host.baseUrl, { waitUntil: "networkidle" });
  await page.waitForFunction(() => document.body.classList.contains("rh-admin"));
  await page.click("#t-new");
  await page.locator("#composer-modal:not([hidden])").waitFor();
  await page.fill("#composer-input", url);
  await page.click("#composer-primary");
}

/** @param {string} url */
async function importDocument(url) {
  const before = new Set((await host.storage.listHoles()).map((/** @type {any} */ hole) => hole.hole_id));
  await importUrl(url);
  await page.waitForSelector(".card.root .doc-content[data-node-id]", { timeout: 20000 });
  const created = (await host.storage.listHoles()).find((/** @type {any} */ hole) => !before.has(hole.hole_id));
  assert.ok(created, `${url} became a stored document`);
  const hole = await host.storage.loadHole(created.hole_id);
  const root = hole.nodes.find((/** @type {any} */ node) => node.id === hole.root_id);
  return { hole, markdown: String(root.markdown), assets: await host.storage.listAssets(hole.hole_id) };
}

/** @param {string} url @param {RegExp} expected */
async function importFails(url, expected) {
  const count = (await host.storage.listHoles()).length;
  await importUrl(url);
  await page.waitForSelector("#ingest-status.error", { timeout: 20000 });
  const message = (await page.textContent("#ingest-status")) || "";
  assert.match(message, expected, `${url}: ${message}`);
  assert.equal((await host.storage.listHoles()).length, count, `${url} saved nothing`);
  return message;
}

async function verifyWeChatArticle() {
  const { hole, markdown, assets } = await importDocument(`${SITE}/wechat`);
  assert.equal(hole.title, "微信文章：缓存一致性");
  assert.match(markdown, /^# 微信文章：缓存一致性/m);
  assert.match(markdown, /\*Source: \[架构笔记\]\(http:\/\/127\.0\.0\.1:\d+\/wechat\) · 2023-11-14\*/, "a source line under the title");
  assert.match(markdown, /写入数据库后\*\*删除缓存\*\*/, "bold inside WeChat spans");
  assert.match(markdown, /```javascript\nfunction update\(key\) \{\n  db\.write\(key\);\n  cache\.del\(key\);\n\}\n```/, "a WeChat code snippet keeps lines and indentation, without line numbers");
  const names = assets.map((/** @type {any} */ asset) => (typeof asset === "string" ? asset : asset.name)).sort();
  assert.deepEqual(names, ["web-image-001.png", "web-image-002.jpg"], "lazy images were saved as assets");
  assert.match(markdown, /!\[架构图\]\(asset:web-image-001\.png\)/);
  assert.match(markdown, /!\[[^\]]*\]\(asset:web-image-002\.jpg\)/);
  assert.match(markdown, new RegExp(`!\\[[^\\]]*\\]\\(${SITE.replace(/[.:/]/g, "\\$&")}/img/gone\\.png\\)`), "a failed image keeps its original address");
  assert.doesNotMatch(markdown, /data:image/, "placeholders are not imported");
  await page.waitForFunction(() => [...document.querySelectorAll(".card.root .doc-content img")]
    .some((img) => img.getAttribute("alt") === "架构图" && img.complete && img.naturalWidth > 0), null, { timeout: 10000 });
  await page.screenshot({ path: path.join(SHOTS, "server-article-wechat.png") });
}

async function verifyBlogArticle() {
  const { markdown, assets } = await importDocument(`${SITE}/blog`);
  assert.match(markdown, /^# Designing idempotent APIs$/m);
  assert.match(markdown, /\*Source: \[Fixture Blog\]\([^)]+\/blog\) · Ada Lovelace · 2024-03-05\*/);
  assert.match(markdown, /```python\ndef retry\(call, attempts=3\):\n    for n in range\(attempts\):\n        try:\n            return call\(\)\n        except TimeoutError:\n            pass\n```/, "fenced code keeps whitespace and language");
  assert.match(markdown, /Use an `Idempotency-Key` header/, "inline code");
  assert.match(markdown, /\*\*never\*\* retry/, "bold");
  assert.match(markdown, /\*at most once\*/, "italic");
  assert.match(markdown, /^3\. Store the key\n4\. Replay the response$/m, "ordered lists keep their start");
  assert.match(markdown, /^- Network\n {2}- Timeouts\n {2}- Resets\n- Server$/m, "nested lists indent");
  assert.match(markdown, /^\| Method \| Idempotent \|\n\| --- \| --- \|\n\| GET \| yes \|\n\| POST \| no \|$/m, "a simple table becomes a GFM table");
  assert.match(markdown, /\[RFC 9110\]\(https:\/\/www\.rfc-editor\.org\/rfc\/rfc9110\)/, "links stay links");
  assert.doesNotMatch(markdown, /Subscribe to the newsletter/, "page chrome is left out");
  assert.equal(assets.length, 1, `the blog's one image was saved:
${markdown}`);
  await page.screenshot({ path: path.join(SHOTS, "server-article-blog.png") });
}

async function verifyCharset() {
  const { markdown } = await importDocument(`${SITE}/gbk`);
  assert.match(markdown, /中文/, "a GBK page decodes");
}

async function verifyFailureCopy() {
  const paste = /paste it into the box instead/;
  const empty = await importFails(`${SITE}/spa`, /no readable text without running its scripts or signing in/);
  assert.match(empty, paste);
  await page.screenshot({ path: path.join(SHOTS, "server-article-failure.png") });
  assert.match(await importFails(`${SITE}/blocked`, /blocks automatic fetching or needs a login/), paste);
  assert.match(await importFails(`${SITE}/members-only`, /blocks automatic fetching or needs a login/), paste);
  await importFails("https://www.bilibili.com/video/BV1xx411c7mD", /Video links aren't supported yet/);
}

function wechatPage() {
  return `<!doctype html><html><head><meta charset="utf-8">
  <meta property="og:title" content="微信文章：缓存一致性"><title></title></head>
  <body><div id="js_article" class="rich_media">
    <h1 class="rich_media_title" id="activity-name">微信文章：缓存一致性</h1>
    <div id="meta_content"><a id="js_name">架构笔记</a><em id="publish_time"></em></div>
    <div class="rich_media_content" id="js_content" style="visibility: hidden; opacity: 0;">
      <section><span style="font-size:15px">先说结论：写入数据库后<strong>删除缓存</strong>，而不是更新缓存。这样做的原因是并发写入时更新缓存会留下脏数据，${LONG}</span></section>
      <section><img class="rich_pages wxw-img" data-src="${"/img/one.png"}" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="架构图" data-type="png"></section>
      <p><span>第二段文字，说明删除缓存的时机与延迟双删。${LONG}</span></p>
      <section class="code-snippet__fix code-snippet__js"><ul class="code-snippet__line-index code-snippet__js"><li></li><li></li><li></li><li></li></ul><pre class="code-snippet__js" data-lang="javascript"><code><span class="code-snippet_outer">function update(key) {</span></code><code><span class="code-snippet_outer">  db.write(key);</span></code><code><span class="code-snippet_outer">  cache.del(key);</span></code><code><span class="code-snippet_outer">}</span></code></pre></section>
      <p><img data-src="/img/two.jpg" src="" data-type="jpeg"></p>
      <p><img data-src="/img/gone.png" alt="丢失的图"></p>
    </div>
  </div>
  <script>var ct = "1700000000";</script>
  </body></html>`;
}

function blogPage() {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
  <title>Designing idempotent APIs | Fixture Blog</title>
  <meta property="og:title" content="Designing idempotent APIs">
  <meta property="og:site_name" content="Fixture Blog">
  <meta name="author" content="Ada Lovelace">
  <meta property="article:published_time" content="2024-03-05T09:00:00Z">
  </head><body>
  <header><nav><a href="/">Home</a> <a href="/about">About</a></nav></header>
  <main><article>
    <h1>Designing idempotent APIs</h1>
    <p>Clients <strong>never</strong> retry blindly; they deliver each request <em>at most once</em> unless the server says otherwise. ${LONG}</p>
    <p>Use an <code>Idempotency-Key</code> header, as discussed in <a href="https://www.rfc-editor.org/rfc/rfc9110">RFC 9110</a>. ${LONG}</p>
    <h2>Retrying</h2>
    <pre><code class="language-python">def retry(call, attempts=3):
    for n in range(attempts):
        try:
            return call()
        except TimeoutError:
            pass
</code></pre>
    <p>The steps continue from the previous section. ${LONG}</p>
    <ol start="3"><li>Store the key</li><li>Replay the response</li></ol>
    <ul><li>Network<ul><li>Timeouts</li><li>Resets</li></ul></li><li>Server</li></ul>
    <table><thead><tr><th>Method</th><th>Idempotent</th></tr></thead><tbody><tr><td>GET</td><td>yes</td></tr><tr><td>POST</td><td>no</td></tr></tbody></table>
    <figure><img data-src="/img/three" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="Retry timeline"><figcaption>Retries over time</figcaption></figure>
    <p>Closing thoughts on why this matters for every payment flow. ${LONG}</p>
  </article></main>
  <aside class="sidebar"><p>Subscribe to the newsletter</p></aside>
  <footer><p>© Fixture Blog</p></footer>
  </body></html>`;
}

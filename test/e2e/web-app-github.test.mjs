/** @protects pinned GitHub walkthroughs, source cards, implementation questions, repository links and visitor previews. */
import assert from "node:assert/strict";
import path from "node:path";
import { routeProvider, seedConfiguredOpenRouter } from "../support/provider-mock.mjs";
import { TEST_ADMIN_KEY, startMockUpstream, startServerHost } from "../support/server-host.mjs";
import { bootWebApp } from "../support/web-app-harness.mjs";
import { selectVisibleText } from "../support/visible-selection.mjs";

const app = await bootWebApp();
const repo = "https://github.com/example/demo";
const sha = "af".repeat(20);
const api = "https://api.github.com/repos/example/demo/";
const raw = `https://raw.githubusercontent.com/example/demo/${sha}/`;
const plan = ['{"files":["src/sync.js","data/read.js"],"symbols":["sync"]}'];
const article = ["# 增量同步\n\n保存游标 [[1:2-3]]，下一次只读取新增的数据。\n\n```return-zero-tour\n[[1:2-3]] 找到入口\n[[1:3]] 检查游标\n```"];
const guideLink = '.card.root a[href$="#return-zero-guide"]';
const permalinks = `.card.root a[href*="${sha}/src/sync.js#L2-L3"]`;
const shots = process.env.RABBITHOLE_SHOTS_DIR;
const errors = [];
/** @type {import("playwright").Page | undefined} */
let activePage;
function observe(page) {
  activePage = page;
  page.setDefaultTimeout(7000);
  page.on("pageerror", (error) => { errors.push(error.message); console.error(error.message); });
}
async function routeGithub(page, proxy = false) {
  const requests = [];
  async function handle(route) {
    const request = route.request();
    const url = proxy ? new URL(request.url()).searchParams.get("url") : request.url();
    requests.push(url);
    assert.equal(request.headers().authorization, proxy ? `Bearer ${TEST_ADMIN_KEY}` : undefined);
    const headers = { "Access-Control-Allow-Origin": "*", "Content-Type": "application/json" };
    if (url.startsWith(api + "commits?")) return route.fulfill({ headers, body: JSON.stringify([{ sha }]) });
    if (url === `${api}git/trees/${sha}?recursive=1`) return route.fulfill({ headers, body: JSON.stringify({ tree: ["README.md", "src/sync.js", "data/save.js", "data/read.js", "docs/demo.txt"].map((path) => ({ path, type: "blob", size: 100 })) }) });
    if (url === raw + "src/sync.js") return route.fulfill({ headers, body: "import { saveCursor } from '../data/save.js';\nfunction sync(cursor) {\n  saveCursor(cursor);\n}\nimport { read } from '../data/read.js';\n" });
    if (url === raw + "data/read.js") return route.fulfill({ headers, body: "export function read() { return 17; }" });
    if (url === raw + "data/save.js") return route.fulfill({ headers, body: "export function saveCursor(cursor) { return cursor; }" });
    if (url === raw + "docs/demo.txt") return route.fulfill({ headers, body: "An extra document." });
    if (url === raw + "README.md") return route.fulfill({ headers, body: "# Example\nIncremental synchronization" });
    return route.fulfill({ headers, status: 404, body: "{}" });
  }
  if (proxy) await page.route("**/api/fetch?*", handle);
  else {
    await page.route("https://api.github.com/repos/example/**", handle);
    await page.route("https://raw.githubusercontent.com/**", handle);
  }
  return requests;
}
async function start(page, input) {
  await page.click("#t-new");
  await page.fill("#composer-input", input);
  assert.equal(await page.textContent("#composer-primary"), "读源码");
  await page.press("#composer-input", "Enter");
  await page.locator("#composer-modal").waitFor({ state: "hidden" });
  await page.locator(permalinks).first().waitFor();
}
async function openSource(page) {
  await page.locator(permalinks).first().click();
  await page.locator(".card.current pre", { hasText: "saveCursor(cursor);" }).waitFor();
}
async function local() {
  const context = await app.browser.newContext({ locale: "zh-CN", viewport: { width: 1280, height: 800 } });
  await seedConfiguredOpenRouter(context);
  const page = await context.newPage();
  observe(page);
  const requests = await routeGithub(page);
  const calls = [];
  await routeProvider(page, { onProviderCall: (body) => calls.push(body), streams: [plan, article, ["游标被持久化。"], plan, article, plan, ["# 同步步骤\n\n更新位置 `sync`[[1:2-3]]。"], ["# 缓存追问\n\n使用已有代码 [[1:2]]。"], ["# 最小实现\n\n教学示例 [[1:1]]。"]] });
  await page.goto(app.baseUrl, { waitUntil: "networkidle" });
  await start(page, repo + " 增量同步是怎么实现的？");
  assert.equal(calls.length, 2);
  assert.match(calls[1].messages[1].content, /3   saveCursor/);
  assert.equal(requests.length, 6);
  await page.click(guideLink);
  const panel = page.locator(".repo-guide");
  await panel.getByRole("button", { name: "查看 2 条依赖" }).click();
  assert.equal(await panel.locator(".repo-detail .repo-edge").count(), 2);
  await panel.getByText("src/ · 1", { exact: true }).click();
  await panel.getByText("sync.js · 有片段", { exact: true }).waitFor();
  assert.equal(await panel.getByText("功能路径", {exact:true}).count(), 0);
  await panel.getByText("阅读路线", { exact: true }).click();
  await panel.getByText(/找到入口/).click();
  await page.locator(".card.current pre", { hasText: "saveCursor(cursor);" }).waitFor();
  assert.equal(calls.length, 2);
  const nav = page.locator(".card.current .repo-nav");
  const source = page.locator(".card.current .doc-content pre");
  const controls = page.locator(".card.current .repo-tools");
  assert.equal(await source.getAttribute("data-lines"), "2\n3");
  const original = await source.textContent();
  await controls.getByText("完整函数").click();
  await nav.getByText("回片段").waitFor();
  assert.equal(await source.getAttribute("data-lines"), "2\n3\n4");
  assert.match(await source.textContent(), /\n}\n?$/);
  await selectVisibleText(page, { rootSelector: ".card.current .doc-content", text: "saveCursor" });
  await page.locator("#ask.visible").waitFor();
  await page.keyboard.press("Escape");
  await nav.getByText("回片段").click();
  await page.locator('.card.current .doc-content pre', {hasText:"saveCursor"}).waitFor();
  await page.waitForFunction(() => document.querySelector('.card.current pre')?.dataset.lines === '2\n3');
  assert.equal(await source.textContent(), original);
  assert.equal(await page.locator(".repo-preview").count(), 0);
  assert.equal(requests.length, 6);
  assert.equal(calls.length, 2);
  await nav.getByText("下一步").click();
  await nav.getByText("检查游标").waitFor();
  await nav.getByText("2 / 2").waitFor();
  await nav.getByText("上一步").click();
  await nav.getByText("1 / 2").waitFor();
  await nav.getByText("回导览").click();
  await panel.getByText(/检查游标/).waitFor();
  await page.keyboard.press("Escape");
  await nav.getByText("回讲解").click();
  await page.locator(".card.root.current").waitFor();
  if (shots) await page.screenshot({ path: path.join(shots, "github-study.png") });
  await openSource(page);
  await controls.getByText("跳转定义").click();
  const jump = page.locator(".card.current .repo-definitions button", { hasText: "saveCursor → data/save.js" });
  await jump.click();
  await page.locator(".card.current pre", { hasText: "export function saveCursor" }).waitFor();
  await nav.getByText("回调用处").click();
  await page.locator(".card.current pre.repo-revealed").waitFor();
  const highlight = await source.locator("code").evaluate(el => {
    const css = getComputedStyle(el);
    return { line: css.getPropertyValue("--call-line").trim(), height: parseFloat(css.lineHeight), gradient: css.backgroundImage };
  });
  assert.equal(highlight.line, "1");
  const offset = parseFloat(highlight.gradient.match(/([\d.]+)px/)?.[1] || "0");
  assert.ok(Math.abs(offset - highlight.height) < 0.1, "highlight starts on the second displayed line, within subpixel rounding");
  await controls.getByText("完整函数").click();
  await nav.getByText("回片段").waitFor();
  assert.equal(await source.getAttribute("data-lines"), "2\n3\n4");
  await nav.getByText("回片段").click();
  await nav.getByText("回讲解").click();
  await page.locator(".card.root.current a.repo-revealed").waitFor();
  assert.equal(await page.locator(permalinks).first().evaluate(a => a.classList.contains("repo-revealed")), true);
  assert.equal(requests.length, 6, "use cached source for definitions and expanded cards");
  assert.equal(calls.length, 2);
  const repeated = page.locator(permalinks);
  assert.equal(await repeated.count(), 1, "no duplicate source list");
  await repeated.last().click();
  await nav.getByText("下一步").click();
  await nav.getByText("2 / 2").waitFor();
  await nav.getByText("上一步").click();
  await nav.getByText("1 / 2").waitFor();
  await nav.getByText("回讲解").click();
  await page.locator(".card.root.current a.repo-revealed").waitFor();
  assert.ok(await repeated.last().evaluate(a => a.classList.contains("repo-revealed")), "a route round trip keeps the exact citation that started it");
  await page.reload({ waitUntil: "networkidle" });
  await openSource(page);
  assert.equal(await page.locator(".card").count(), 5, "reuse saved source, definition and expanded cards");
  assert.equal(await source.getAttribute("data-lines"), "2\n3");
  assert.equal(requests.length, 6, "opening saved code needs no new requests");
  await nav.getByText("回导览").click();
  await panel.getByRole("button", { name: "查看 2 条依赖" }).click();
  await panel.locator(".repo-detail .repo-via").first().click();
  await page.locator(".card.current pre", { hasText: "../data/save.js" }).waitFor();
  assert.equal(requests.length, 6);
  await nav.getByText("回导览").click();
  await panel.locator(".repo-detail").waitFor();
  await panel.getByText("docs/ · 1", { exact: true }).click();
  await panel.getByText("demo.txt", { exact: true }).click();
  await page.locator(".card.current pre", { hasText: "An extra document." }).waitFor();
  assert.equal(requests.at(-1), raw + "docs/demo.txt");
  assert.equal(requests.length, 8, "after reload, fetch only the pinned tree and requested file");
  assert.equal(requests.at(-2), `${api}git/trees/${sha}?recursive=1`);
  await nav.getByText("回导览").click();
  await panel.getByText("demo.txt · 已展开", { exact: true }).click();
  assert.equal(requests.length, 8);
  await nav.getByText("回讲解").click();
  await page.locator(".card.root.current").waitFor();
  await openSource(page);
  if (shots) await page.screenshot({ path: path.join(shots, "github-code.png") });
  await selectVisibleText(page, { rootSelector: ".card.current .doc-content", text: "saveCursor" });
  await page.fill("#ask-text", "为什么保存？");
  await page.press("#ask-text", "Control+Enter");
  await page.locator(".card .doc-content", { hasText: "游标被持久化" }).waitFor();
  assert.match(JSON.stringify(calls[2]), /saveCursor/);
  assert.match(calls[2].messages[1].content, /Current project source excerpts/);
  assert.match(calls[2].messages[1].content, /function saveCursor/);
  await page.keyboard.press("Escape");
  await start(page, repo);
  await selectVisibleText(page, { rootSelector: ".card.root .doc-content", text: "保存游标" });
  await page.click("#ask-implementation");
  await page.locator(".card:not(.root) .doc-content", { hasText: "更新位置" }).waitFor();
  assert.equal(requests.filter((url) => url.startsWith(api + "commits?")).length, 2, "reuse pinned revision when branching");
  assert.match(calls.at(-1).messages[1].content, /保存游标/);
  const count = calls.length;
  const network = requests.length;
  await selectVisibleText(page, { rootSelector: ".card.current .doc-content", text: "sync" });
  await page.click("#ask-implementation");
  await page.locator(".card .doc-content", { hasText: "使用已有代码" }).waitFor();
  assert.equal(calls.length, count + 1, "skip planning for known identifiers");
  assert.equal(requests.length, network, "reuse SHA, tree and source without a new GitHub read");
  await page.locator(`.card:not(.root) a[href*="${sha}/src/sync.js#L2-L3"]`).first().click();
  await page.locator(".card.current pre").waitFor();
  await selectVisibleText(page, { rootSelector: ".card.current .doc-content", text: "saveCursor" });
  await page.fill("#ask-text", "我的项目用 TypeScript，不能增加依赖");
  await page.click("#ask-reuse");
  await page.locator(".card .doc-content", { hasText: "教学示例" }).waitFor();
  assert.match(calls.at(-1).messages[0].content, /original teaching implementation/);
  assert.match(calls.at(-1).messages[0].content, /adapter can replace/);
  assert.match(calls.at(-1).messages[1].content, /我的项目用 TypeScript，不能增加依赖/);
  assert.equal(requests.length, network);
  await page.click("#t-new");
  await page.fill("#composer-input", "https://github.com/example/missing");
  await page.press("#composer-input", "Enter");
  await page.locator("#ingest-status.error", { hasText: "公开仓库" }).waitFor();
  assert.ok(await page.isEnabled("#composer-primary"));
  await context.close();
}
async function server() {
  const upstream = await startMockUpstream();
  const host = await startServerHost({ env: { LLM_BASE_URL: upstream.baseUrl } });
  try {
    upstream.streams.push(plan, article);
    const admin = await app.browser.newPage({ locale: "zh-CN" });
    observe(admin);
    await admin.addInitScript((key) => localStorage.setItem("rh-admin-key", key), TEST_ADMIN_KEY);
    const requests = await routeGithub(admin, true);
    await admin.goto(host.baseUrl, { waitUntil: "networkidle" });
    await start(admin, repo + "/blob/main/src/sync.js#L2-L3");
    assert.ok(requests.includes(api + "commits?per_page=1&sha=main"));
    assert.equal(upstream.calls.length, 2);
    assert.equal(JSON.parse(upstream.calls[1].body.messages[1].content).file.start, 2);
    const url = admin.url();
    await admin.close();
    const saved = await host.storage.loadHole(new URL(url).pathname.slice(1));
    assert.match(saved.nodes[0].markdown, /#return-zero-guide/);
    assert.doesNotMatch(saved.nodes[0].markdown, /return-zero-tour/);
    saved.nodes[0].markdown = saved.nodes[0].markdown.replace("#return-zero-guide", "#sidelearn-guide");
    await host.storage.saveHole(saved);
    const visitor = await app.browser.newPage();
    observe(visitor);
    const writes = [];
    visitor.on("request", (req) => { if (req.method() !== "GET") writes.push(req.method()); });
    await visitor.goto(url, { waitUntil: "networkidle" });
    await visitor.click('.card.root a[href$="#sidelearn-guide"]');
    await visitor.locator('.repo-guide [data-action="tab"][data-index="1"]').first().click();
    await visitor.locator(".repo-lesson").first().click();
    await visitor.locator(".card.current pre", { hasText: "saveCursor(cursor);" }).waitFor();
    assert.equal(await visitor.locator(".card.current .repo-tools button").count(), 0);
    assert.equal(await visitor.locator(".card.current pre").getAttribute("data-lines"), "2\n3");
    await visitor.locator(".card.current .repo-nav [data-action=next]").click();
    await visitor.locator('.card.current pre[data-lines="3"]').waitFor();
    await visitor.locator(".card.current .repo-nav [data-action=article]").click();
    await visitor.locator(".card.root.current").waitFor();
    await openSource(visitor);
    assert.deepEqual(writes, []);
    assert.equal((await host.storage.loadHole(new URL(url).pathname.slice(1))).nodes.length, 1);
    await visitor.close();
  } finally { await host.close(); await upstream.close(); }
}
try {
  await local();
  await server();
  assert.deepEqual(errors, []);
} catch (error) {
  if (activePage && !activePage.isClosed()) {
    console.error((await activePage.locator("body").innerText()).slice(-700));
    if (shots) await activePage.screenshot({ path: path.join(shots, "github-failure.png") });
  }
  throw error;
} finally { await app.close(); }

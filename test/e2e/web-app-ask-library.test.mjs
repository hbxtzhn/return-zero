/** @protects explicit library questions, validated citations, persistence and read-only boundaries. */
import assert from "node:assert/strict";
import { waitForTestHook } from "../support/wait-for-test-hook.mjs";
import { buildHole, importHoles } from "../support/knowledge-fixtures.mjs";
import { routeProvider, seedConfiguredOpenRouter } from "../support/provider-mock.mjs";
import { assertActionRow, bootWebApp } from "../support/web-app-harness.mjs";
import { TEST_ADMIN_KEY, startMockUpstream, startServerHost } from "../support/server-host.mjs";

const app = await bootWebApp();
const upstream = await startMockUpstream();
const server = await startServerHost({ env: { LLM_BASE_URL: upstream.baseUrl, DAILY_LLM_LIMIT: "1" } });
const holes = [buildHole({ title: "Transport", markdown: "Transport protocols", branches: [
  { title: "Reno", markdown: "Reno reduces its congestion window after packet loss." },
] }), buildHole({ title: "BBR", markdown: "BBR estimates bottleneck bandwidth and round-trip time." }),
buildHole({ title: "Unrelated", markdown: "Unrelated phrase platypus" })];
const question = "Reno 和 BBR 有什么区别？";
const errors = [];
async function search(page, text) {
  await page.keyboard.press("Control+k");
  await page.locator("#pal-text").fill(text);
}
async function ask(page, text = question) {
  await search(page, text);
  await page.click("#pal-ask");
  await page.locator(".library-answer").waitFor();
}
try {
  const context = await app.browser.newContext({ locale: "zh-CN" });
  await seedConfiguredOpenRouter(context);
  const page = await context.newPage();
  page.setDefaultTimeout(6500);
  page.on("pageerror", e => { errors.push(e.message); console.error(e); });
  const calls = [];
  const reply = "Reno 与 BBR 的区别 [1] 和 [2]。用 `queue[0]` 和 `queue[1]` 记录两项。[99]";
  await routeProvider(page, { onProviderCall: body => calls.push(body), streams: [[reply], [reply], [reply]], providerDelayMs: 200 });
  await page.goto(app.baseUrl, { waitUntil: "networkidle" });
  await importHoles(page, holes);
  await search(page, "Reno");
  await page.locator(".pal-item:not([hidden])", { hasText: "Reno" }).first().waitFor();
  assert.equal(await page.innerText("#pal-ask"), "问知识库 · AI");
  assert.equal(await page.getAttribute("#pal-ask", "aria-label"), "问知识库 · AI");
  await page.keyboard.press("Enter");
  await page.locator(".card.current .card-title", { hasText: "Reno" }).waitFor();
  assert.equal(calls.length, 0);
  await ask(page, "zxypqprx");
  await page.locator(".library-answer .related-status", { hasText: "没有找到" }).waitFor();
  await page.keyboard.press("Escape");
  assert.equal(calls.length, 0);
  await ask(page);
  await page.locator(".answer-body a").first().waitFor();
  assert.equal(calls.length, 1);
  assert.match(calls[0].messages[0].content, /Simplified Chinese/);
  const data = JSON.parse(calls[0].messages[1].content);
  assert.equal(data.sources.length, 2);
  assert.doesNotMatch(JSON.stringify(data), /platypus/);
  assert.equal(await page.locator(".answer-body a").count(), 2);
  assert.doesNotMatch(await page.innerText(".answer-body"), /99/);
  assert.match(await page.innerText(".answer-body"), /queue\[0\].*queue\[1\]/);
  assert.equal(await page.innerText(".library-answer [data-save]"), "保存为文档");
  await page.click(".library-answer [data-save]");
  await page.locator(".card.root .card-title", { hasText: question }).waitFor();
  await page.reload();
  await page.locator(".card.root .doc-content a").first().waitFor();
  await waitForTestHook(page, "readStoredHole");
  const copy = await page.evaluate(() => window.__rabbitholeTest.readStoredHole());
  assert.equal(copy.nodes[0].extensions.knowledge_links.length, 2);
  assert.match(await page.innerText(".card.root .doc-content"), /queue\[0\].*queue\[1\]/);
  assert.equal(calls.length, 1);
  await page.locator(".card.root .doc-content a").first().click();
  await page.waitForFunction(() => CSS.highlights.has("related-passage"));
  await page.click("#t-project");
  await page.waitForSelector(".graph-plate-group");
  await page.setViewportSize({ width: 360, height: 760 });
  await ask(page);
  await page.locator(".answer-body a").first().waitFor();
  assert.ok(await page.locator("#palette-panel").evaluate(el => el.scrollWidth <= el.clientWidth));
  await page.locator(".answer-body a").first().click();
  await page.waitForSelector(".card.current");
  const sent = page.waitForRequest(req => req.method() === "POST" && req.url().endsWith("/chat/completions"));
  await ask(page);
  const request = await sent;
  const aborted = page.waitForEvent("requestfailed", req => req === request);
  await page.keyboard.press("Escape");
  assert.match((await aborted).failure()?.errorText || "", /ABORTED/);
  assert.ok(await page.locator("#palette").isHidden());
  assert.equal(await page.locator(".library-answer [data-save]").count(), 0);
  await context.close();

  const comparisons = await app.browser.newContext({ locale: "zh-CN" });
  await seedConfiguredOpenRouter(comparisons);
  const pair = await comparisons.newPage();
  pair.setDefaultTimeout(7000);
  const compared = [];
  await routeProvider(pair, { onProviderCall: body => compared.push(body), streams: [["比较 [1] 和 [2]。"], ["比较 [1] 和 [2]。"]] });
  await pair.goto(app.baseUrl, { waitUntil: "networkidle" });
  const events = buildHole({ title: "libuv epoll", markdown: "libuv dispatches events via epoll on Linux." });
  events.nodes[0].extensions.study = { questions: ["如何唤醒事件循环？"] };
  await importHoles(pair, [holes[2], buildHole({ title: "Redis epoll", markdown: "Redis uses epoll on Linux." }),
    buildHole({ title: "Redis epoll 副本", markdown: "Redis uses epoll on Linux." }), events]);
  await pair.locator(".card.root .learn-known", { hasText: "Redis epoll" }).waitFor();
  assert.equal(compared.length, 0);
  assert.equal(await pair.locator(".card.root .learn-known [data-compare]").count(), 1, "duplicate excerpts appear once");
  const compareButton = pair.locator(".card.root .learn-known [data-compare]");
  const setFooters = async (known, next) => {
    await pair.click("#t-settings");
    await pair.click('[data-settings-section="appearance"]');
    for (const [id, value] of [["known", known], ["next", next]]) {
      const control = pair.locator(`#footer-${id}`);
      if (await control.isChecked() !== value) await control.press("Space");
      assert.equal(await control.isChecked(), value);
    }
    await pair.keyboard.press("Escape");
    await pair.waitForSelector("#settings-sheet", { state: "hidden" });
  };
  await setFooters(false, true);
  assert.equal(await compareButton.count(), 0);
  assert.equal(await pair.locator(".card.root [data-question]").count(), 1);
  await setFooters(false, false);
  await pair.reload({ waitUntil: "networkidle" });
  await pair.waitForSelector(".card.root .doc-content");
  assert.equal(await pair.locator(".card.root .learn-next").count(), 0);
  await pair.click(".card.root .card-expand");
  await pair.waitForSelector(".reader-pane.current");
  assert.equal(await pair.locator(".reader-pane.current .learn-next").count(), 0);
  await setFooters(true, false);
  await pair.waitForSelector(".reader-pane.current .learn-known [data-compare]");
  assert.equal(await pair.locator(".reader-pane.current [data-question]").count(), 0);
  await setFooters(true, true);
  await pair.click(".reader-pane.current .learn-next summary");
  await pair.waitForSelector(".reader-pane.current [data-question]");
  await pair.click("#reader-restore");
  await compareButton.waitFor();
  assert.equal(await pair.locator(".card.root [data-question]").count(), 1);
  const language = async (id) => {
    await pair.click("#t-settings");
    await pair.click('[data-settings-section="appearance"]');
    await pair.click(`[data-output-language="${id}"]`);
    await pair.keyboard.press("Escape");
    await pair.waitForSelector("#settings-sheet", { state: "hidden" });
  };
  await language("en");
  assert.equal(await compareButton.innerText(), "AI compare");
  assert.equal(await pair.locator(".card.root .learn-hint").count(), 0);
  await pair.click(".card.root .learn-next summary");
  assert.equal(await pair.locator(".card.root [data-question]").innerText(), "如何唤醒事件循环？");
  await language("zh");
  assert.equal(compared.length, 0, "changing visibility and language never sends text to a model");
  assert.equal(await compareButton.innerText(), "AI 对比");
  assert.match(await compareButton.getAttribute("title"), /两张卡片/);
  await compareButton.click();
  await pair.locator(".answer-body a").first().waitFor();
  assert.equal(compared.length, 1);
  assert.match(compared[0].messages[0].content, /Cite both sides/);
  const pairSources = JSON.parse(compared[0].messages[1].content).sources;
  assert.deepEqual(pairSources.map(s => s.title), ["libuv epoll", "Redis epoll"]);
  assert.doesNotMatch(JSON.stringify(compared), /platypus/);
  await pair.keyboard.press("Escape");
  await pair.locator(".card.root .card-more").click();
  await pair.click("#cm-related");
  await pair.locator(".related-row").first().waitFor();
  await assertActionRow(pair.locator(".related-row").first().locator(".related-action"), 3);
  assert.equal(await pair.locator('.related-row [data-action="compare"]').first().innerText(), "AI 对比");
  assert.equal(await pair.locator('.related-row [data-action="place"]').first().getAttribute("title"), "添加只读引用");
  await pair.locator('.related-row [data-action="compare"]').first().click();
  await pair.locator(".answer-body a").first().waitFor();
  await pair.click(".library-answer [data-save]");
  await pair.locator(".card.root .doc-content a").first().waitFor();
  assert.equal((await pair.evaluate(() => window.__rabbitholeTest.readStoredHole())).nodes[0].extensions.knowledge_links.length, 2);
  await comparisons.close();

  const citations = await app.browser.newContext({ locale: "zh-CN" });
  await seedConfiguredOpenRouter(citations);
  const reader = await citations.newPage();
  reader.setDefaultTimeout(7000);
  await routeProvider(reader, { streams: [["两处 [1] 和 [2]"]] });
  await reader.goto(app.baseUrl, { waitUntil: "networkidle" });
  await importHoles(reader, [buildHole({ title: "画布缩放", markdown: "## 触发\n\n- `e.ctrlKey` 用于判断。\n\n## 步进\n\n比例 $s=2$ 时，读取 `e.deltaY`。" })]);
  await ask(reader, "ctrlKey 和 deltaY");
  await reader.waitForSelector(".answer-body a");
  await reader.click(".library-answer [data-save]");
  await reader.locator(".card.root .doc-content a").first().waitFor();
  const savedUrl = reader.url();
  const quotes = [];
  for (const number of [1, 2]) {
    await reader.goto(savedUrl, { waitUntil: "networkidle" });
    await reader.locator(`.card.root a[href$="&cite=${number}"]`).first().click();
    await reader.waitForFunction(() => CSS.highlights.has("related-passage"));
    quotes.push(await reader.evaluate(() => String([...CSS.highlights.get("related-passage")][0])));
  }
  assert.ok(quotes.some(text => text.startsWith("e.ctrlKey")));
  assert.ok(quotes.some(text => text.includes("e.deltaY")));
  await citations.close();

  const unconfigured = await app.browser.newPage({ locale: "zh-CN" });
  unconfigured.setDefaultTimeout(6500);
  await unconfigured.goto(app.baseUrl, { waitUntil: "networkidle" });
  await importHoles(unconfigured, [holes[0]]);
  await ask(unconfigured);
  await unconfigured.locator(".library-answer .related-status", { hasText: "请先配置" }).waitFor();
  await unconfigured.close();

  for (const hole of holes) await server.storage.saveHole(hole);
  const admin = await app.browser.newPage({ locale: "en-US" });
  admin.setDefaultTimeout(6500);
  await admin.goto(server.baseUrl, { waitUntil: "networkidle" });
  await search(admin, "Reno");
  assert.ok(await admin.locator("#pal-ask").isHidden());
  await admin.keyboard.press("Escape");
  await admin.click("#t-lock");
  await admin.fill("#unlock-key", TEST_ADMIN_KEY);
  const oldGraph = await admin.locator(".graph-svg").elementHandle();
  let resumeListing = () => {};
  const listing = new Promise(resolve => { resumeListing = () => resolve(undefined); });
  await admin.route("**/api/holes", async route => {
    await listing;
    await route.continue();
  }, { times: 1 });
  await admin.click("#unlock-submit");
  await admin.waitForSelector("body.rh-admin");
  try { await search(admin, question); } finally { resumeListing(); }
  await admin.waitForFunction(el => !el.isConnected, oldGraph);
  assert.ok(await admin.locator("#pal-text").isVisible(), "refresh after unlock keeps the newly opened search");
  assert.equal(await admin.inputValue("#pal-text"), question);
  upstream.streams.push(["Answer [1]."]);
  await admin.click("#pal-ask");
  await admin.waitForSelector(".answer-body a");
  assert.match(upstream.calls[0].body.messages[0].content, /English/);
  const home = admin.url();
  let release = () => {};
  const gate = new Promise(resolve => { release = () => resolve(undefined); });
  await admin.route("**/api/holes/*", async route => {
    if (route.request().method() === "PUT") await gate;
    await route.continue();
  });
  const write = admin.waitForRequest(req => req.method() === "PUT" && req.url().includes("/api/holes/"));
  assert.equal(await admin.innerText(".library-answer [data-save]"), "Save and publish");
  await admin.click(".library-answer [data-save]");
  const pending = await write;
  await admin.keyboard.press("Escape");
  const saved = admin.waitForResponse(response => response.request() === pending);
  release();
  assert.ok((await saved).ok());
  await admin.locator(".rail-row", { hasText: question }).waitFor({ state: "attached" });
  assert.equal(admin.url(), home, "a completed write must not navigate after dismissal");
  await ask(admin);
  await admin.locator(".library-answer .related-status", { hasText: "limit" }).waitFor();
  assert.equal(upstream.calls.length, 1);
  assert.deepEqual(errors, []);
} finally { await app.close(); await server.close(); await upstream.close(); }

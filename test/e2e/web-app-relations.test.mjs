/** @protects selection-based cross-document discovery, manual typed links and backlinks. */
import assert from "node:assert/strict";
import path from "node:path";
import { buildHole, importHoles } from "../support/knowledge-fixtures.mjs";
import { routeProvider, seedConfiguredOpenRouter } from "../support/provider-mock.mjs";
import { bootWebApp } from "../support/web-app-harness.mjs";
import { selectVisibleText } from "../support/visible-selection.mjs";

const app = await bootWebApp();
const { browser, baseUrl } = app;
const context = await browser.newContext({ locale: "zh-CN", viewport: { width: 1280, height: 800 } });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => { errors.push(e.message); console.error(e.message); });
page.setDefaultTimeout(6500);
const shots = process.env.RABBITHOLE_SHOTS_DIR;
async function openRelated(card = ".card.root") {
  await page.locator(`${card} .card-more`).click();
  await page.locator("#cm-related").click();
  await page.locator(".related-panel").waitFor();
}
async function storedLinks() {
  return page.evaluate(async () => {
    const h = await window.__rabbitholeTest.readStoredHole();
    return h.nodes.find((n) => n.id === h.root_id).extensions.knowledge_links || [];
  });
}
try {
  await seedConfiguredOpenRouter(context);
  let calls = 0;
  await routeProvider(page, { onProviderCall: () => calls++ });
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  const target = buildHole({ title: "网络原理", markdown: "# 网络原理\n\n传输层。", branches: [
    { title: "拥塞窗口与慢启动", markdown: "TCP 如何调整拥塞窗口，取决于丢包情况。", quote: "传输层" },
  ] });
  const source = buildHole({ title: "传输层笔记", markdown: "# 传输层笔记\n\nTCP 如何调整拥塞窗口？\n\n唯一无关词 NeutrinoXYZ" });
  await importHoles(page, [target, ...["连接建立", "报文结构", "握手协议", "网络调试"].map((title) => buildHole({ title, markdown: `TCP 与${title}` })),
    buildHole({ title: "并查集", markdown: "不相交集合" }), source]);
  const sourceUrl = page.url();
  const row = page.locator(".related-hit");
  await selectVisibleText(page, { text: "TCP", rootSelector: ".card.root .doc-content" });
  await page.locator("#ask-related").click();
  await row.first().waitFor();
  assert.equal(await row.count(), 3);
  assert.match(await row.first().innerText(), /拥塞窗口与慢启动/);
  if (shots) await page.screenshot({ path: path.join(shots, "related-preview.png") });
  await page.getByRole("button", { name: "查看全部 5 条" }).click();
  assert.equal(await row.count(), 5);
  await page.locator('[data-action="choose"]').first().click();
  await page.getByRole("button", { name: "底层实现" }).click();
  await page.getByText("已建立关联 · 底层实现").waitFor();
  const links = await storedLinks();
  assert.equal(links.length, 1);
  assert.equal(links[0].quote, "TCP");
  assert.equal(links[0].nodeId, target.nodes[1].id);
  await page.reload({ waitUntil: "networkidle" });
  await openRelated();
  await page.getByText("已关联 · 底层实现").waitFor();
  const query = page.locator(".related-panel input[type=search]");
  await query.fill("拥塞窗口");
  await query.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  assert.ok(await query.isVisible(), "choosing a candidate must not visit the first result");
  assert.equal(page.url(), sourceUrl);
  await row.first().click();
  await page.waitForSelector(`.card.current[data-id="${target.nodes[1].id}"]`);
  await page.waitForFunction(() => CSS.highlights.has("related-passage"));
  await openRelated(`.card[data-id="${target.nodes[1].id}"]`);
  await page.getByText("来自对方 · 底层实现").waitFor();
  await row.first().click();
  await page.waitForURL(sourceUrl);
  await page.waitForSelector(".card.root.current");
  await selectVisibleText(page, { text: "NeutrinoXYZ", rootSelector: ".card.root .doc-content" });
  assert.ok(await page.locator("#ask-related").isHidden(), "an unrelated selection shows no link");
  await page.keyboard.press("Escape");
  await openRelated();
  await page.locator('[data-action="remove"]').click();
  await page.getByText("已解除关联").waitFor();
  assert.deepEqual(await storedLinks(), []);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator(".related-panel input[type=search]").fill("并查集");
  await page.locator('[data-action="choose"]').click();
  await page.locator(".related-types input").fill("一起复习");
  if (shots) await page.screenshot({ path: path.join(shots, "related-phone.png") });
  assert.ok(await page.locator(".related-panel").evaluate((el) => el.scrollWidth <= el.clientWidth));
  await page.locator('[data-action="custom"]').click();
  await page.getByText("已建立关联 · 一起复习").waitFor();
  assert.equal((await storedLinks())[0].type, "一起复习");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+k");
  await page.locator("#pal-text").waitFor();
  for (const key of ["ArrowDown", "ArrowUp", "Escape"]) {
    const handled = await page.locator("#pal-text").evaluate((el, key) => {
      const event = new KeyboardEvent("keydown", { key, isComposing: true, bubbles: true, cancelable: true });
      el.dispatchEvent(event);
      return event.defaultPrevented;
    }, key);
    assert.equal(handled, false, `leave ${key} to the input method`);
  }
  assert.ok(await page.locator("#pal-text").isVisible());
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.locator("#palette").waitFor({ state: "hidden" });
  await page.click("#t-project");
  await page.locator(".graph-plate").first().waitFor();
  const edge = page.locator(".graph-relation-hit.overview");
  await edge.waitFor();
  assert.equal(await edge.count(), 1, "only the remaining confirmed link appears on the graph");
  await page.locator('.graph-link-modes [data-mode="tags"]').click();
  assert.ok(await edge.isHidden());
  await page.locator('.graph-link-modes [data-mode="links"]').click();
  await edge.focus();
  await page.keyboard.press("Enter");
  await page.locator(".graph-world.relation-focus").waitFor();
  assert.match(await page.locator(".graph-link-detail").innerText(), /一起复习/);
  if (shots) await page.screenshot({ path: path.join(shots, "related-graph.png") });
  await page.keyboard.press("Escape");
  assert.ok(await page.locator(".graph-link-detail").isHidden());
  for (let i = 0; i < 12 && !(await page.locator(".graph-relation-hit.detail").isVisible()); i++) await page.click("#t-zin");
  await page.locator(".graph-relation-hit.detail").press("Enter");
  const pose = await page.getAttribute(".graph-world", "transform");
  await page.locator('.graph-link-detail [data-side="to"]').click();
  await page.locator(".card.root .doc-content", { hasText: "不相交集合" }).waitFor();
  await page.goBack();
  await page.locator('.graph-link-modes [data-mode="links"][aria-pressed="true"]').waitFor();
  assert.equal(await page.getAttribute(".graph-world", "transform"), pose);
  await importHoles(page, [
    ...["epoll internals", "Kafka", "ZooKeeper internals"].map(title => buildHole({ title, markdown: `# ${title}\n\nImplementation notes.` })),
    buildHole({ title: "依赖关系", markdown: "# 依赖关系\n\nRedis uses epoll, while Kafka uses ZooKeeper." }),
  ]);
  await selectVisibleText(page, { text: "Redis", rootSelector: ".card.root .doc-content" });
  await page.locator("#ask-related").click();
  await row.first().waitFor();
  assert.deepEqual(await row.count(), 1);
  assert.match(await row.first().innerText(), /epoll internals/);
  assert.deepEqual(await storedLinks(), []);
  assert.equal(calls, 0, "discovery and manual linking use no model");
  assert.deepEqual(errors, []);
} catch (error) {
  if (shots) await page.screenshot({ path: path.join(shots, "related-failure.png") });
  throw error;
} finally {
  await context.close();
  await app.close();
}

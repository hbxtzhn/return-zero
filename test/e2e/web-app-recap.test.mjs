/** @protects Branch recaps, ordinary notes and source navigation. */
import assert from "node:assert/strict";
import { startMockUpstream, startServerHost, TEST_ADMIN_KEY } from "../support/server-host.mjs";
import { bootWebApp } from "../support/web-app-harness.mjs";
import { buildHole, importHoles } from "../support/knowledge-fixtures.mjs";
import { routeProvider, seedConfiguredOpenRouter } from "../support/provider-mock.mjs";

const app = await bootWebApp();
const context = await app.browser.newContext({ locale: "zh-CN", viewport: { width: 1440, height: 950 } });
const page = await context.newPage();
const errors = [], calls = [];
page.on("pageerror", e => { errors.push(e.message); console.error(e.message); });
page.setDefaultTimeout(7000);
const hole = buildHole({ title: "向量教程", markdown: "## 多头注意力\n\n三个头分别投影到 37 维。", branches: [
  { title: "注意力维度", markdown: "我猜是 64 维。", question: "每头多少维？" },
  { title: "其他想法", markdown: "PRIVATE_NOTE", note: true },
] });
hole.nodes[1].extensions.study = { questions: ["原文里的多头注意力是多少维？", "原文提到随机森林吗？"] };
const id = hole.nodes[1].id;
const card = page.locator(`.card[data-id="${id}"]`);
const read = () => page.evaluate(() => window.__rabbitholeTest.readStoredHole());
async function menu(item) {
  await page.evaluate(() => window.__rabbitholeTest.waitForCanvasViewSettled());
  await card.locator(".card-more").click();
  await page.click(`#cm-${item}`);
}
try {
  await seedConfiguredOpenRouter(context);
  await routeProvider(page, { onProviderCall: body => calls.push(body), streams: [["三个头一共 111 维。"], ["原文写的是 37 维。"], ["TITLE: 每头维度\n每个头为 37 维。"], ["TITLE: 无法核实\n材料不足。"]] });
  await page.goto(app.baseUrl, { waitUntil: "networkidle" });
  await importHoles(page, [hole]);
  assert.equal(await page.locator("#cm-marks, #cm-sketch, #cm-note-review, #cm-parallel").count(), 0);
  assert.equal(calls.length, 0);
  await menu("recap");
  const dialog = page.locator(".study-recap");
  const action = name => dialog.locator(`[data-recap=${name}]`);
  await dialog.waitFor();
  assert.ok(await action("check").isDisabled());
  await action("cancel").click();
  assert.equal(calls.length, 0);
  await menu("recap");
  await dialog.locator("textarea").first().fill("我的猜测是 64");
  await action("draft").click();
  await action("save").waitFor();
  assert.doesNotMatch(calls[0].messages[1].content, /我的猜测|PRIVATE_NOTE/);
  assert.equal((await read()).nodes.length, 3);
  await action("check").click();
  await page.waitForFunction(() => document.querySelector(".recap-result textarea")?.value.includes("原文写的是"));
  assert.match(calls[1].messages[1].content, /我的猜测是 64/);
  assert.equal(JSON.parse(calls[1].messages[1].content).steps.length, 2);
  await page.setViewportSize({ width: 375, height: 667 });
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().bottom <= innerHeight));
  await dialog.locator(".recap-result textarea").fill("我确认是 37 维。");
  await action("save").click();
  await dialog.waitFor({ state: "detached" });
  const stored = await read();
  assert.equal(stored.nodes.length, 4);
  assert.equal(stored.nodes.at(-1).origin.kind, "note");
  assert.equal(stored.nodes.at(-1).extensions?.sketch, undefined);
  assert.equal(stored.nodes.at(-1).parent_id, id);
  assert.match(stored.nodes.at(-1).markdown, /我确认是 37/);
  assert.doesNotMatch(JSON.stringify(stored), /我的猜测是 64/);
  assert.equal(calls.length, 2);
  await page.setViewportSize({ width: 1440, height: 950 });
  async function openBranch() {
    await page.keyboard.press("Control+k");
    await page.fill("#pal-text", "注意力维度");
    await page.locator("#pal-results .pal-item:visible", { hasText: "注意力维度" }).first().click();
    await page.evaluate(() => window.__rabbitholeTest.waitForCanvasViewSettled());
  }
  await openBranch();
  await card.locator(".learn-next summary").click();
  await card.locator(".learn-next button").first().click();
  const ref = page.locator(".card .study-sources button", { hasText: "多头注意力" });
  await ref.waitFor();
  assert.match(calls[2].messages[1].content, /三个头分别投影到 37 维/);
  await ref.click();
  await page.waitForFunction(() => CSS.highlights?.has("related-passage"));
  assert.equal(await page.locator(".learn-back").count(), 0);
  await page.keyboard.press("Control+k");
  await page.fill("#pal-text", "每头维度");
  await page.locator("#pal-results .pal-item:visible", {hasText:"每头维度"}).first().click();
  await page.locator(".card.current .study-sources").waitFor();
  await openBranch();
  if (!(await card.locator(".learn-next button").first().isVisible())) await card.locator(".learn-next summary").click();
  await card.locator(".learn-next button").nth(1).click();
  await page.locator(".card .card-title", { hasText: "无法核实" }).first().waitFor();
  assert.equal(await page.locator(".study-sources", { hasText: "未检索到" }).count(), 0);
  const linked = (await read()).nodes.find(n => n.title === "每头维度");
  assert.equal(linked.extensions.study.references.links.length, 1);
  assert.doesNotMatch(JSON.stringify(linked.extensions.study.references), /分别投影/);
  await page.reload({ waitUntil: "networkidle" });
  await ref.waitFor();
  assert.equal(calls.length, 4);
  const upstream = await startMockUpstream();
  const server = await startServerHost({ env: { LLM_BASE_URL: upstream.baseUrl } });
  try {
    await server.storage.saveHole(hole);
    const url = `${server.baseUrl}/${hole.hole_id}`;
    await page.goto(url, { waitUntil: "networkidle" });
    await page.locator(".card.root .card-more").click();
    assert.ok(await page.locator("#cm-recap").isHidden());
    await page.keyboard.press("Escape");
    await card.locator(".card-more").click();
    assert.ok(await page.locator("#cm-recap").isHidden());
    await page.keyboard.press("Escape");
    await page.click("#t-lock");
    await page.fill("#unlock-key", TEST_ADMIN_KEY);
    await page.click("#unlock-submit");
    await page.waitForSelector("body.rh-admin");
    await menu("recap");
    await action("draft").click();
    await action("save").waitFor();
    assert.equal(await action("save").innerText(), "另存并公开");
    assert.equal((await server.storage.loadHole(hole.hole_id)).nodes.length, 3);
    await dialog.locator(".recap-result textarea").fill("确认后发布的笔记");
    await action("save").click();
    await dialog.waitFor({ state: "detached" });
    const published = await server.storage.loadHole(hole.hole_id);
    assert.match(published.nodes.at(-1).markdown, /确认后发布的笔记/);
    assert.equal(upstream.calls.length, 1);
    assert.doesNotMatch(JSON.stringify(upstream.calls[0].body), /PRIVATE_NOTE|sl-marks/);
  } finally { await server.close(); await upstream.close(); }
  assert.deepEqual(errors, []);
} finally { await context.close(); await app.close(); }

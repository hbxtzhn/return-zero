/** @protects branch extraction through the card menu, round trips and backlinks. */
import assert from "node:assert/strict";
import { waitForTestHook } from "../support/wait-for-test-hook.mjs";
import { buildHole, portableFile } from "../support/knowledge-fixtures.mjs";
import { routeProvider, seedConfiguredOpenRouter } from "../support/provider-mock.mjs";
import { assertActionRow, bootWebApp } from "../support/web-app-harness.mjs";

const app = await bootWebApp();
const context = await app.browser.newContext({ locale: "zh-CN", viewport: { width: 1440, height: 820 } });
const page = await context.newPage();
page.setDefaultTimeout(6500);
const errors = [];
page.on("pageerror", error => { errors.push(error.message); console.error(error); });
try {
  await seedConfiguredOpenRouter(context);
  let calls = 0;
  await routeProvider(page, { onProviderCall: () => calls++ });
  await page.goto(app.baseUrl, { waitUntil: "networkidle" });
  const file = portableFile(buildHole({ title: "Settings", markdown: "Settings", branches: [
    { title: "Branch", quote: "Settings", markdown: "A branch body\n\n![chart](asset:chart.png)", children: [
      { title: "Detail", markdown: "nested" }, { title: "Memo", note: true, quote: "body", markdown: "a note" },
    ] },
  ] }));
  const png = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 24;
    canvas.height = 10;
    canvas.getContext("2d").fillRect(0, 0, 24, 10);
    return canvas.toDataURL().split(",")[1];
  });
  const payload = JSON.parse(file.buffer.toString());
  payload.assets["chart.png"] = png;
  await page.setInputFiles("#file-md", { ...file, buffer: Buffer.from(JSON.stringify(payload)) });
  await page.waitForSelector(".card.root .doc-content");
  const stored = () => page.evaluate(() => window.__rabbitholeTest.readStoredHole());
  await waitForTestHook(page, "readStoredHole");
  const original = await stored();
  const branch = page.locator(".card").filter({ has: page.locator(".card-title", { hasText: /^Branch$/ }) });
  const card = page.locator(".card.root");
  const menu = async () => {
    await page.evaluate(() => window.__rabbitholeTest.waitForCanvasViewSettled());
    await branch.locator(".card-more").click();
  };
  assert.equal(await card.locator(".doc-content").innerText(), "Settings");
  for (const children of [true, false]) {
    await menu();
    assert.equal(await page.innerText("#cm-extract"), "复制为新文档");
    await page.click("#cm-extract");
    await page.fill('.branch-document [name=title]', children ? "Full" : "Single");
    await assertActionRow(page.locator(".branch-document .unlock-foot button"), 2, 34, { equalWidth: true });
    assert.ok(await page.isChecked('.branch-document [name=children]'));
    if (!children) await page.uncheck('.branch-document [name=children]');
    await page.click(".branch-document [data-create]");
    await card.locator(".card-title", { hasText: children ? "Full" : "Single" }).waitFor();
    await page.reload();
    await card.locator(".doc-content", { hasText: "A branch body" }).waitFor();
    await waitForTestHook(page, "readStoredHole");
    const copy = await stored();
    await page.waitForFunction(() => document.querySelector(".card.root .doc-content img")?.naturalWidth === 24);
    assert.deepEqual(await page.evaluate(async () => (await window.__rabbitholeTest.inspectAssets()).names), ["chart.png"]);
    assert.equal(copy.nodes.length, children ? 3 : 2);
    assert.ok(copy.nodes.some(n => n.markdown.includes("a note")));
    await page.evaluate(() => window.__rabbitholeTest.waitForCanvasViewSettled());
    await card.locator(".card-more").click();
    assert.ok(await page.locator("#cm-extract").isHidden());
    await page.click("#cm-edit-body");
    await page.fill(".body-editor", "Independent edit");
    await page.keyboard.press("Control+Enter");
    await card.locator(".doc-content", { hasText: "Independent edit" }).waitFor();
    await card.locator(".card-more").click();
    await page.click("#cm-related");
    await page.locator(".related-hit", { hasText: "分支来源" }).first().click();
    await branch.locator(".doc-content", { hasText: "A branch body" }).waitFor();
    assert.equal((await stored()).hole_id, original.hole_id);
    await menu();
    await page.click("#cm-related");
    await page.locator(".related-hit", { hasText: "来自对方 · 分支来源" }).first().waitFor();
    await page.keyboard.press("Escape");
  }
  assert.equal(calls, 0);
  assert.deepEqual(errors, []);
} finally { await app.close(); }

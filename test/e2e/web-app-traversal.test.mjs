/** @protects reading positions, proportional resize, PDF citations, secondary tabs and graph traversal. */
import assert from "node:assert/strict";
import { waitForTestHook } from "../support/wait-for-test-hook.mjs";
import { bootWebApp } from "../support/web-app-harness.mjs";
import { buildHole, importHoles } from "../support/knowledge-fixtures.mjs";
import { routeProvider, seedConfiguredOpenRouter } from "../support/provider-mock.mjs";
import { ATTENTION_PDF_TWO_PAGE_PATH } from "../support/attention-pdf.mjs";

const app = await bootWebApp();
const context = await app.browser.newContext({ locale: "zh-CN", viewport: { width: 1280, height: 820 } });
const page = await context.newPage();
const errors = [];
page.on("pageerror", e => { errors.push(e.message); console.error(e.message); });
page.setDefaultTimeout(8000);
const settled = () => page.evaluate(() => window.__rabbitholeTest.waitForCanvasViewSettled());
const root = page.locator(".card.root");
const body = root.locator(".card-body");
async function resize(alt) {
  await settled();
  const handle = await root.locator(".card-resize").boundingBox();
  const x = handle.x + handle.width / 2, y = handle.y + handle.height / 2;
  if (alt) await page.keyboard.down("Alt");
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 80, y + 50, { steps: 5 });
  await page.mouse.up();
  if (alt) await page.keyboard.up("Alt");
}
const dimensions = () => root.evaluate(el => ({ w: el.offsetWidth, h: el.offsetHeight, font: parseFloat(getComputedStyle(el.querySelector(".doc-content")).fontSize) }));
try {
  await seedConfiguredOpenRouter(context);
  const calls = [];
  await routeProvider(page, { streams: [["论文 [1]。"]], onProviderCall: body => calls.push(body) });
  await page.goto(app.baseUrl, { waitUntil: "networkidle" });
  await page.setInputFiles("#file-md", ATTENTION_PDF_TWO_PAGE_PATH);
  await page.waitForSelector('.rh-pdf-page[data-page="2"]', { state: "attached" });
  await waitForTestHook(page, "readStoredHole");
  const pdf = await page.evaluate(() => window.__rabbitholeTest.readStoredHole());
  const paper = pdf.nodes[0];
  const line = paper.extensions.pdf.lines.find(l => l.p === 2 && paper.markdown.slice(l.s, l.e).includes("ByteNet"));
  assert.ok(line);
  await importHoles(page, [buildHole({ title: "缩放与阅读", tags: ["阅读"], markdown: [
    "# 缩放与阅读", "```js\n" + "x".repeat(240) + "\n```", "|" + "列|".repeat(14) + "\n|" + "---|".repeat(14) + "\n|" + "正文|".repeat(14),
    "$$\n" + "x+".repeat(60) + "y\n$$", "段落。\n\n".repeat(80),
  ].join("\n\n"), branches: [{ title: "缩放细节", markdown: "这是分支里的原文。" }] })]);
  const url = page.url();
  await settled();
  for (const selector of ["pre", "table", ".katex-display"]) {
    assert.ok(await root.locator(selector).first().evaluate(el => el.scrollWidth > el.clientWidth));
  }
  const before = await dimensions();
  await resize(true);
  const enlarged = await dimensions();
  assert.ok(enlarged.font > before.font && enlarged.w > before.w);
  assert.ok(Math.abs(enlarged.w / enlarged.h - before.w / before.h) < 0.01);
  await resize(false);
  assert.equal((await dimensions()).font, enlarged.font);
  await body.evaluate(el => { el.scrollTop = 635; });
  await page.waitForFunction(() => document.querySelector(".card.root .card-body").scrollTop === 635);
  const popup = context.waitForEvent("page");
  await page.click("#t-project", { modifiers: ["Control"] });
  const graph = await popup;
  await graph.waitForSelector(".graph-plate");
  assert.equal(page.url(), url);
  await graph.close();
  await page.keyboard.press("Control+k");
  await page.fill("#pal-text", "ByteNet");
  await page.click("#pal-ask");
  await page.locator(".answer-sources a").first().waitFor();
  const evidence = JSON.parse(calls[0].messages.at(-1).content).sources[0].passage;
  assert.ok(evidence.length <= 900);
  assert.match(evidence, /ByteNet.*building block/i, "the model receives the continuation across a printed line break");
  assert.equal(page.url(), url, "reading the answer leaves the canvas in place");
  assert.match(await page.locator(".answer-sources a").first().innerText(), /p\. 2/);
  await page.locator(".answer-body a").first().click();
  await page.waitForFunction(() => CSS.highlights.has("related-passage"));
  const mark = await page.evaluate(() => {
    const range = /** @type {Range} */ ([...CSS.highlights.get("related-passage")][0]);
    return [range.startContainer.parentElement.closest("[data-page]")?.getAttribute("data-page"), range.toString()];
  });
  assert.equal(mark[0], "2");
  assert.match(mark[1], /ByteNet/);
  const scale = await page.textContent("#zoom-label");
  await page.locator(".card.root .rh-pdf-scroll").dispatchEvent("wheel", { ctrlKey: true, deltaY: -20 });
  assert.equal(await page.textContent("#zoom-label"), scale, "PDF zoom does not zoom the canvas");
  await page.locator("#web-toast [data-notice-action]").click();
  await page.waitForURL(url);
  await page.waitForFunction(() => Math.abs(document.querySelector(".card.root .card-body")?.scrollTop - 635) < 3);
  assert.equal((await dimensions()).font, enlarged.font);
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForFunction(() => Math.abs(document.querySelector(".card.root .card-body")?.scrollTop - 635) < 3);
  await page.click("#t-project");
  const branch = page.locator(".graph-card:not(.note)").first();
  await branch.waitFor();
  const branchId = await branch.getAttribute("data-node");
  const zoom = async (target, deltaY) => {
    const box = await target.boundingBox();
    await target.dispatchEvent("wheel", { ctrlKey: true, deltaY, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 });
  };
  const pose = () => page.getAttribute(".graph-world", "transform");
  const toLimit = async (target, direction) => {
    for (let i = 0; i < 32; i++) {
      if (await page.textContent("#zoom-label") === (direction < 0 ? "250%" : "15%")) return;
      await zoom(target, direction * 100);
    }
    assert.fail("wheel zoom did not reach the expected boundary");
  };
  await toLimit(branch, -1);
  assert.equal(await page.textContent("#zoom-label"), "250%");
  assert.match(await page.locator(".graph-tip.preview").innerText(), /这是分支里的原文/);
  const previous = await pose();
  await page.locator(".graph-svg").dispatchEvent("wheel", { ctrlKey: true, clientX: 33, clientY: 140, deltaY: -60 });
  assert.equal(await pose(), previous, "empty space has no zoom destination");
  await zoom(branch, -1);
  assert.equal(new URL(page.url()).pathname, "/", "a residual wheel delta does not open a document");
  await page.waitForTimeout(220); // a new gesture, beyond WHEEL_IDLE_MS
  await zoom(branch, -20);
  await page.waitForURL(url);
  await page.locator(`.card.current[data-id="${branchId}"]`).waitFor();
  await settled();
  await toLimit(page.locator("#viewport"), 1);
  assert.equal(await page.textContent("#zoom-label"), "15%");
  await zoom(page.locator("#viewport"), 100);
  assert.equal(page.url(), url, "continued wheel input stops at the canvas boundary");
  await zoom(page.locator("#viewport"), 1);
  await page.locator("#viewport").dispatchEvent("wheel", { deltaY: 100 });
  assert.equal(page.url(), url, "plain scrolling stays on the canvas");
  await page.click("#t-zout");
  await branch.waitFor();
  assert.equal(await pose(), previous);
  // A touchscreen pinch uses its midpoint, independent of pointer capture.
  await branch.evaluate(el => {
    const svg = document.querySelector(".graph-svg");
    const box = el.getBoundingClientRect();
    const fire = (type, id, dx) => svg.dispatchEvent(new PointerEvent(type, { pointerType: "touch", pointerId: id, bubbles: true,
      clientX: box.x + box.width / 2 + dx, clientY: box.y + box.height / 2 }));
    fire("pointerdown", 1, -50);
    fire("pointerdown", 2, 50);
    fire("pointermove", 2, 78);
    fire("pointerup", 1, -50);
    fire("pointerup", 2, 78);
  });
  await page.waitForURL(url);
  await page.locator(`.card.current[data-id="${branchId}"]`).waitFor();
  await settled();
  await page.goBack();
  await branch.waitFor();
  assert.notEqual(await pose(), previous, "history restores the shifted pinch midpoint");
  await page.click("#zoom-label");
  const plate = page.locator(`.graph-plate-group[data-hole="${new URL(url).pathname.slice(1)}"]`);
  await plate.hover();
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -120);
  await page.keyboard.up("Control");
  await page.waitForFunction(() => document.querySelector("#zoom-label").textContent === "110%");
  await toLimit(plate, -1);
  await page.locator(".graph-tip.preview:not([hidden])").waitFor();
  assert.match(await page.locator(".graph-tip.preview div").innerText(), /段落/);
  const rootPose = await pose();
  await page.waitForTimeout(220);
  await zoom(plate, -120);
  await page.waitForURL(url);
  await page.locator(".card.root.current").waitFor();
  await settled();
  await toLimit(page.locator("#viewport"), 1);
  await page.waitForTimeout(220);
  await zoom(page.locator("#viewport"), 30);
  await branch.waitFor();
  assert.equal(await pose(), rootPose);
  assert.equal(calls.length, 1);
  assert.deepEqual(errors, []);
} finally { await app.close(); }

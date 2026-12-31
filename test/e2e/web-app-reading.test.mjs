/** @protects Web reading presets, local typography, glyph loading and personal preferences. */
import assert from "node:assert/strict";
import { waitForTestHook } from "../support/wait-for-test-hook.mjs";
import path from "node:path";
import { buildHole, importHoles } from "../support/knowledge-fixtures.mjs";
import { bootWebApp } from "../support/web-app-harness.mjs";

const app = await bootWebApp();
const page = await app.browser.newPage({ locale: "zh-CN", viewport: { width: 1280, height: 800 } });
const shots = process.env.RABBITHOLE_SHOTS_DIR;
const errors = [];
const requests = [];
page.on("pageerror", error => errors.push(error.message));
page.on("request", request => { if (request.resourceType() === "font") requests.push(request.url()); });
page.setDefaultTimeout(9000);
const root = page.locator(".card.root .doc-content");
let openCount = 0;
const openTimings = [];
async function open() {
  const started = await page.evaluate(() => performance.now());
  await page.click("#t-settings");
  await page.click('[data-settings-section="appearance"]');
  openCount += 1;
  if (shots && openCount === 1) await page.screenshot({ path: path.join(shots, "reading-loading-or-ready.png") });
  await page.waitForSelector("[data-face]");
  const ready = await page.evaluate(() => performance.now());
  openTimings.push({ open: openCount, started, ready, elapsed: ready - started });
}
async function readStyle() {
  return root.evaluate(el => {
    const body = getComputedStyle(el);
    return [body.fontSize, body.lineHeight, getComputedStyle(el.querySelector("p")).marginBottom, body.letterSpacing];
  });
}
try {
  await page.goto(app.baseUrl, { waitUntil: "networkidle" });
  assert.equal(requests.filter(url => url.includes("reading-")).length, 0);
  const article = { title: "阅读测试", markdown: "## 画布和卡片\n\n回答还没来，卡片先出现了。\n\n读到 TCP 时调用 `submitAsk`。\n\n## 继续阅读\n\n下一节。" };
  await importHoles(page, [buildHole(article)]);
  assert.deepEqual(await readStyle(), ["16px", "26.4px", "7px", "normal"]);
  const menu = page.locator("#cardmenu");
  for (const theme of ["light", "dark"]) {
    if (await page.getAttribute("html", "data-theme") !== theme) await page.click("#t-theme");
    await page.click(".card.root .card-more");
    await menu.waitFor();
    const label = menu.locator("#cm-related .sm-label");
    assert.ok(await label.evaluate(async el => {
      const s = getComputedStyle(el);
      const faces = await document.fonts.load('14px SL-controls', el.textContent);
      return s.fontFamily.includes("SL-controls") && s.fontSize === "14px" && faces.length > 0;
    }));
    assert.ok(await menu.evaluate(el => {
      const panel = getComputedStyle(el);
      const strip = getComputedStyle(el.querySelector(".cm-size-stepper"));
      return panel.borderTopWidth === "1px" && panel.boxShadow !== "none" &&
        strip.backgroundColor !== "rgba(0, 0, 0, 0)" &&
        [...el.querySelectorAll(".sm-item, .cm-text-btn")].every(button => {
          const s = getComputedStyle(button);
          return s.borderTopWidth === "0px" && s.boxShadow === "none" && s.backgroundImage === "none";
        });
    }), "only the menu has a frame and the text-size controls share one background");
    const related = menu.locator("#cm-related");
    const idle = await related.evaluate(el => getComputedStyle(el).backgroundColor);
    await related.hover();
    await page.waitForFunction(color => getComputedStyle(document.querySelector("#cm-related")).backgroundColor !== color, idle);
    for (const key of ["Home", "End"]) {
      await page.keyboard.press(key);
      assert.ok(await menu.evaluate(el => {
        const button = el.querySelector(":focus-visible");
        if (!button) return false;
        const s = getComputedStyle(button), rect = button.getBoundingClientRect(), box = el.getBoundingClientRect();
        const inset = parseFloat(s.outlineWidth) + parseFloat(s.outlineOffset);
        return s.outlineStyle !== "none" && Math.min(rect.top - box.top, box.bottom - rect.bottom) >= inset;
      }), `visible keyboard focus after ${key}`);
    }
    assert.equal(await menu.locator("#cm-pin").innerText(), "置顶卡片");
    assert.equal(await menu.locator("#cm-parallel").count(), 0);
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden" });
  }
  await page.click("#t-theme");
  await page.click(".card.root .card-expand");
  assert.equal(await page.getAttribute("#reader-restore", "title"), "返回画布 · Esc");
  const reader = page.locator(".reader-pane.current .doc-content");
  const paragraph = () => reader.locator("p").first().evaluate(el => {
    const s = getComputedStyle(el);
    return [s.fontSize, s.lineHeight, s.marginBottom];
  });
  assert.deepEqual(await paragraph(), ["16px", "28px", "13px"]);
  const headings = await reader.locator("h2").evaluateAll(els => els.map(el => {
    const s = getComputedStyle(el);
    return { weight: s.fontWeight, top: parseFloat(s.marginTop) };
  }));
  assert.deepEqual(headings[0], { weight: "600", top: 0 });
  assert.ok(Math.abs(headings[1].top - 16 * 1.3 * 1.64) < 0.1);
  assert.equal(await root.locator("h2").last().evaluate(el => getComputedStyle(el).fontWeight), "600");
  await open();
  assert.equal(await page.inputValue('[data-control="line"]'), "1.75");
  assert.equal(await page.inputValue('[data-control="gap"]'), "13");
  await page.keyboard.press("Escape");
  await page.click("#reader-restore");
  assert.equal(requests.filter(url => url.includes("reading-controls-")).length, 1);
  const code = root.locator("code");
  const mono = await code.evaluate(el => getComputedStyle(el).fontFamily);
  await open();
  assert.equal(await page.locator("[data-face] option").count(), 6);
  assert.equal(await page.inputValue('[data-control="line"]'), "1.65");
  assert.equal(await page.inputValue('[data-control="gap"]'), "7");
  const original = await root.innerText();
  assert.equal(await page.locator("#settings-theme-row + #settings-language-row").count(), 1);
  await page.click('[data-output-language="en"]');
  assert.equal(await page.innerText("#settings-theme-label"), "Theme");
  assert.equal(await page.innerText(".reading-sample p:last-child"), "Why does the sending rate increase gradually?");
  assert.equal(await root.innerText(), original);
  await page.keyboard.press("Escape");
  await page.click("#t-share");
  assert.equal(await page.innerText("#sm-doc"), "Copy card Markdown");
  assert.ok(await page.locator("#sm-trail").isHidden());
  await page.keyboard.press("Escape");
  await page.reload();
  await root.waitFor();
  assert.equal(await page.getAttribute("html", "lang"), "en");
  await open();
  await page.click('[data-output-language="zh"]');
  await page.click("#settings-nav-asking");
  assert.equal(await page.locator(".asking-surface h4").first().innerText(), "选中文字时");
  await page.click("#settings-nav-appearance");
  await page.waitForSelector("[data-face]");
  assert.equal(await root.innerText(), original);
  await page.locator(".reading-status summary").click();
  await page.click('[data-style="book"]');
  await page.getByText("字体已加载。", { exact: true }).waitFor();
  assert.deepEqual(await readStyle(), ["17px", "28.9px", "8px", "0.2px"]);
  assert.equal(await code.evaluate(el => getComputedStyle(el).fontFamily), mono);
  assert.equal(await code.evaluate(el => getComputedStyle(el).letterSpacing), "normal");
  assert.ok(!requests.some(url => /reading-(hand|print|round|book-extra)/.test(url)), "unused fonts must stay lazy");
  if (shots) await page.screenshot({ path: path.join(shots, "reading-book.png") });
  for (const face of ["print", "round", "hand"]) {
    await page.selectOption("[data-face]", face);
    await page.getByText("字体已加载。", { exact: true }).waitFor();
    assert.ok((await root.evaluate(el => getComputedStyle(el).fontFamily)).includes(`SL-${face}`));
  }
  await page.click('[data-style="mi"]');
  assert.equal(await page.inputValue("[data-face]"), "mi");
  await page.setInputFiles('.reading-settings input[type="file"]', { name: "unrelated.ttf", mimeType: "font/ttf", buffer: Buffer.from("bad") });
  await page.locator('.reading-status [role="status"]').getByText(/请选择 MiSans-Light/).waitFor();
  if (shots) await page.screenshot({ path: path.join(shots, "reading-failure-recovery.png") });
  await page.selectOption("[data-face]", "book");
  for (const [key, value] of Object.entries({ size: "18", line: "1.8", gap: "10", spacing: "0.4" })) {
    await page.locator(`[data-control="${key}"]`).fill(value);
  }
  assert.equal(await page.locator("[data-reading-step]").count(), 0);
  await page.locator('[data-control="size"]').fill("20");
  assert.deepEqual(await readStyle(), ["20px", "36px", "10px", "0.4px"]);
  await page.reload({ waitUntil: "networkidle" });
  assert.deepEqual(await readStyle(), ["20px", "36px", "10px", "0.4px"]);
  await waitForTestHook(page, "exportPortable");
  const saved = await page.evaluate(() => window.__rabbitholeTest.exportPortable());
  assert.equal(saved.hole.nodes[0].font_scale, 1);
  assert.doesNotMatch(JSON.stringify(saved.hole), /rh-reading-style|SL-book/);
  await importHoles(page, [buildHole({ ...article, branches: [{ title: "笔记", note: true, markdown: "学习笔记。" }] })]);
  const note = page.locator(".card-note .structured-note").first();
  assert.match(await note.evaluate(el => getComputedStyle(el).fontFamily), /SL-hand/);
  await page.setViewportSize({ width: 390, height: 844 });
  await open();
  await page.selectOption("[data-notes]", "body");
  assert.match(await note.evaluate(el => getComputedStyle(el).fontFamily), /SL-book/);
  await page.click("[data-style-reset]");
  assert.equal(await page.inputValue("[data-face]"), "oppo");
  await page.locator('[data-control="size"]').fill("24");
  assert.equal((await readStyle())[0], "24px");
  await page.locator('[data-control="size"]').fill("12");
  assert.equal((await readStyle())[0], "12px");
  await page.click("[data-style-reset]");
  assert.equal(await page.inputValue('[data-control="size"]'), "16");
  assert.deepEqual(await readStyle(), ["16px", "26.4px", "7px", "normal"]);
  assert.ok(await page.locator(".reading-settings").evaluate(el => el.scrollWidth <= el.clientWidth));
  if (shots) await page.screenshot({ path: path.join(shots, "reading-mobile.png") });
  // A previously stored value may coincide with an old default. Keep it until reset.
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.evaluate(() => localStorage.setItem("rh-reading-style", JSON.stringify({ face: "oppo", line: 1.65, gap: 7 })));
  await page.reload({ waitUntil: "networkidle" });
  await page.click(".card.root .card-expand");
  assert.deepEqual(await paragraph(), ["16px", "26.4px", "7px"]);
  await open();
  await page.click('[data-style="book"]');
  assert.deepEqual(await paragraph(), ["17px", "28.9px", "8px"]);
  assert.equal(await reader.locator("h2").first().evaluate(el => getComputedStyle(el).fontWeight), "500");
  await page.click('[data-style="oppo"]');
  assert.deepEqual(await paragraph(), ["16px", "28px", "13px"]);
  await page.locator('[data-control="gap"]').fill("9");
  assert.deepEqual(await paragraph(), ["16px", "28px", "9px"]);
  assert.deepEqual(await readStyle(), ["16px", "26.4px", "9px", "normal"]);
  await page.keyboard.press("Escape");
  await page.click("#reader-restore");
  await page.reload({ waitUntil: "networkidle" });
  await page.click(".card.root .card-expand");
  assert.deepEqual(await paragraph(), ["16px", "28px", "9px"]);
  await open();
  await page.locator('[data-control="line"]').fill("1.8");
  assert.deepEqual(await paragraph(), ["16px", "28.8px", "9px"]);
  await page.click("[data-style-reset]");
  assert.deepEqual(await paragraph(), ["16px", "28px", "13px"]);
  assert.deepEqual(await readStyle(), ["16px", "26.4px", "7px", "normal"]);
  assert.ok(requests.every(url => !url.startsWith("http") || url.startsWith(app.baseUrl)));
  assert.deepEqual(errors, []);
  console.log(`settings open timings ${JSON.stringify(openTimings)}`);
} finally {
  await app.close();
}

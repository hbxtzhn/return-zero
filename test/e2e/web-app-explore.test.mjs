/** @protects Generated exploration questions, deep context and navigation without duplicate model calls. */
import assert from "node:assert/strict";
import { bootWebApp } from "../support/web-app-harness.mjs";
import { selectVisibleText } from "../support/visible-selection.mjs";
import { routeProvider, seedConfiguredOpenRouter } from "../support/provider-mock.mjs";
import { buildHole, importHoles } from "../support/knowledge-fixtures.mjs";
const app = await bootWebApp();
try {
  const context = await app.browser.newContext({ locale: "zh-CN", viewport: { width: 1360, height: 850 } });
  await seedConfiguredOpenRouter(context);
  const page = await context.newPage();
  page.setDefaultTimeout(7000);
  const errors = [], calls = [];
  page.on("pageerror", err => { errors.push(err.message); console.error(err.message); });
  await routeProvider(page, { onProviderCall: body => calls.push(body), streams: [
    ["# 画布原理\n\n使用相机。\n<!", "--return-zero-next: [\"为什么要换算坐标？\",\"为什么要换算坐标？\",\"可以直接缩放吗？\"] -->"],
    ['TITLE: 坐标变换\n坐标相乘。\n<!--return-zero-next: {"summary":"坐标相乘。","concepts":["坐标","未出现在答案中的词"],"coverage":["intuition"],"questions":["鼠标如何保持不动？"]} -->'],
    ["TITLE: 鼠标锚点\n调整偏移。"],
  ] });
  await page.goto(app.baseUrl, { waitUntil: "networkidle" });
  await page.click("#t-new");
  const goal = "我想做一个无限画布，请讲讲缩放";
  await page.fill("#composer-input", goal);
  await page.locator("#composer-input").dispatchEvent("keydown", { key:"Enter", ctrlKey:true, isComposing:true });
  assert.ok(await page.locator("#composer-input").isVisible(), "IME confirmation must not submit a question");
  assert.equal(calls.length, 0);
  await page.press("#composer-input", "Enter");
  const root = page.locator(".card.root");
  const first = root.locator(".learn-next button").first();
  await root.locator(".learn-next summary").click();
  await first.waitFor();
  assert.equal(await root.locator(".learn-next button").count(), 2);
  assert.equal(await root.locator(".learn-hint").count(), 0);
  assert.equal(calls.length, 1);
  assert.doesNotMatch(await root.locator(".doc-content").innerText(), /为什么要换算|return-zero-next/);
  await first.click();
  const child = page.locator(".card.current .learn-next button", { hasText: "鼠标如何保持不动" });
  await page.locator(".card:not(.root) .learn-next summary").first().click();
  await child.waitFor();
  await first.locator(".learn-answered").waitFor();
  const second = page.locator('.card:not(.root) [data-question="0"]').first();
  await child.click();
  await page.locator(".card.current .doc-content", { hasText: "调整偏移" }).waitFor();
  await second.locator(".learn-answered").waitFor();
  assert.equal(await page.locator(".card:not(.root) .learn-hint").count(), 0, "all answered, no send hint");
  assert.equal(calls.length, 3);
  assert.match(calls[0].messages[0].content, /one small case/);
  for (const call of calls.slice(1)) assert.match(call.messages[0].content, /parent's example[\s\S]*counterexample/);
  for (const call of calls) assert.match(call.messages[0].content, /no follow-ups[\s\S]*<!--return-zero-next:/);
  const saved = await page.evaluate(() => window.__rabbitholeTest.readStoredHole());
  const lesson = saved.nodes.find(node => node.title === "坐标变换");
  assert.deepEqual(lesson.extensions.study.index, { summary: "坐标相乘。", concepts: ["坐标"], coverage: ["intuition"] });
  assert.doesNotMatch(lesson.markdown, /return-zero-next|coverage|未出现在答案中的词/);
  const sent = calls.at(-1).messages[1].content;
  for (const part of [goal, "为什么要换算坐标", "鼠标如何保持不动", "坐标相乘", "使用相机"]) assert.ok(sent.includes(part), part);
  assert.doesNotMatch(sent, /return-zero-next|可以直接缩放/);
  const trail = page.locator(".card.current .learn-trail");
  const pathButton = trail.locator('[data-step="path"]');
  await selectVisibleText(page, { rootSelector: ".card.current .doc-content", text: "调整偏移" });
  await page.locator("#ask.visible").waitFor();
  await pathButton.press("Enter");
  await page.locator(".learn-choices").waitFor();
  assert.equal(await page.locator("#ask.visible").count(), 0, "the learning path replaces the selection popup");
  await page.keyboard.press("Escape");
  assert.equal(await page.locator("#palette.visible, #ask.visible").count(), 0);
  assert.ok(await pathButton.evaluate(el => document.activeElement === el));
  await pathButton.click();
  await page.locator(".learn-choices button", { hasText: "画布原理" }).click();
  await page.locator(".card.root.current").waitFor();
  assert.equal(await page.locator(".learn-back").count(), 0);
  await page.keyboard.press("Control+k");
  await page.fill("#pal-text", "调整偏移");
  await page.locator("#pal-results .pal-item:visible", {hasText: "调整偏移"}).first().click();
  await page.locator(".card.current .doc-content", { hasText: "调整偏移" }).waitFor();
  await trail.locator('[data-step="parent"]').click();
  await child.waitFor();
  await page.reload({ waitUntil: "networkidle" });
  await root.locator(".learn-next summary").click();
  await first.press("Enter");
  await child.waitFor({state:"attached"});
  assert.equal(await page.locator(".card").count(), 3);
  assert.equal(calls.length, 3);
  await page.locator(".card.current .card-expand").click();
  assert.equal(await page.locator(".reader-pane .learn-trail").count(), 0);
  await page.locator(".reader-pane .learn-next details", {hasText:"鼠标如何保持不动"}).locator("summary").first().click();
  await page.locator(".reader-pane .learn-next button", { hasText: "鼠标如何保持不动" }).first().click();
  await page.locator(".reader-pane .doc-content", { hasText: "调整偏移" }).waitFor();
  assert.equal(calls.length, 3);
  await page.keyboard.press("Escape");
  await importHoles(page, [buildHole({ title: "坐标系", markdown: "前面的内容。\n\n".repeat(70) + "需要精确定位这句话。\n\n" + "后面的内容。\n\n".repeat(35),
    branches: [{ title: "变换", question: "为什么？", quote: "精确定位", markdown: "这是第一条分支。" },
      { title: "向量", question: "如何计算？", markdown: "这是另一条分支。" }] })]);
  const transform = page.locator(".card:not(.root)", { hasText: "第一条分支" });
  await transform.locator('[data-step="origin"]').press("Enter");
  await page.waitForFunction(() => {
    const mark = document.querySelector(".card.root mark[data-child]")?.getBoundingClientRect();
    const box = document.querySelector(".card.root .card-body")?.getBoundingClientRect();
    return mark && box && mark.top > box.top && mark.bottom < box.bottom;
  });
  await root.locator('mark[data-child]').first().click();
  await trail.locator('[data-step="path"]').click();
  await page.locator(".learn-choices button", { hasText: "向量" }).click();
  await page.locator(".card.current .doc-content", { hasText: "另一条分支" }).waitFor();
  const overlap = buildHole({ title: "缓存", markdown: "Redis 缓存失效",
    branches: [{ title: "淘汰", question: "Redis 如何淘汰?", markdown: "先检查内存占用。\n\n".repeat(45) + "比较 LRU 和 LFU。",
      children: [{ title: "策略", quote: "比较 LRU", markdown: "访问顺序。\n\n".repeat(45) }] }] });
  overlap.nodes[0].extensions.study = { questions: ["Ｒｅｄｉｓ如何淘汰？"] };
  overlap.nodes[2].position = { ...overlap.nodes[1].position };
  await importHoles(page, [overlap]);
  const settle = () => page.evaluate(() => window.__rabbitholeTest.waitForCanvasViewSettled());
  const front = () => page.locator(".card.current").evaluate(el => {
    const rect = el.getBoundingClientRect();
    return document.elementFromPoint(rect.x + rect.width/2, rect.y + rect.height/2)?.closest(".card")?.getAttribute("data-id");
  });
  await settle();
  await root.locator(".learn-next summary").click();
  await root.locator(".learn-next [data-question]").press("Enter");
  await settle();
  assert.equal(await front(), overlap.nodes[1].id);
  assert.equal(await page.locator(".card").count(), 3, "equivalent question opens the existing answer");
  const deep = page.locator(`.card[data-id="${overlap.nodes[2].id}"]`);
  await deep.locator('[data-step="origin"]').press("Enter");
  await settle();
  assert.equal(await front(), overlap.nodes[1].id);
  await page.waitForFunction(() => document.querySelector(".card.current .card-body").scrollTop > 500);
  await page.locator(".card.current mark[data-child]").first().click();
  await settle();
  assert.equal(await front(), overlap.nodes[2].id);
  const reopened = buildHole({ title: "去重", markdown: "原文。", branches: [
    { title: "窗口", question: "保存多久？", markdown: "与重试窗口一致。" },
  ] });
  reopened.nodes[0].extensions.study = { questions: ["保存多久？"] };
  await importHoles(page, [reopened]);
  await settle();
  await root.locator(".learn-next summary").click();
  await root.locator(".learn-answered").waitFor();
  await page.locator(".card:not(.root) .card-more").click();
  await page.click("#cm-delete");
  await page.waitForSelector("#branch-undo.visible");
  assert.equal(await root.locator(".learn-answered").count(), 0);
  assert.equal(await root.locator(".learn-hint").count(), 0);
  await page.click("#branch-undo [data-notice-action]");
  await root.locator(".learn-answered").waitFor({ state: "attached" });
  assert.equal(await root.locator(".learn-hint").count(), 0);
  assert.equal(calls.length, 3);
  assert.deepEqual(errors, []);
} finally { await app.close(); }

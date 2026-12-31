/** @protects Two-sided canvas layout, local arrangement, one-step undo, zoom and nearby follow-up answers. */
import assert from "node:assert/strict";
import { waitForTestHook } from "../support/wait-for-test-hook.mjs";
import { waitForAsync } from "../support/wait-for-async.mjs";
import path from "node:path";
import { bootWebApp } from "../support/web-app-harness.mjs";
import { buildHole, importHoles } from "../support/knowledge-fixtures.mjs";
import { routeProvider, seedConfiguredOpenRouter } from "../support/provider-mock.mjs";

const app = await bootWebApp();
const context = await app.browser.newContext({ locale: "zh-CN", viewport: { width: 1600, height: 1000 } });
const page = await context.newPage();
const calls = [], errors = [];
page.on("pageerror", e => errors.push(e.message));
page.setDefaultTimeout(9000);
const settled = () => page.evaluate(() => window.__rabbitholeTest.waitForCanvasViewSettled());
const pose = () => page.locator("#world").evaluate(el => el.style.transform);
const boxes = () => page.locator(".card[data-id]").evaluateAll(cards => cards.map(el => ({
  id: el.dataset.id, x: parseFloat(el.style.left), y: parseFloat(el.style.top), w: el.offsetWidth, h: el.offsetHeight,
})));
const shot = async name => {
  if (process.env.RABBITHOLE_SHOTS_DIR) await page.screenshot({ path: path.join(process.env.RABBITHOLE_SHOTS_DIR, name + ".png") });
};
const branch = (title, text, quote) => ({ title, question: title, quote, markdown: `## ${title}\n\n${text}\n\n` + "调用前，客户端先核对服务端公开的能力和参数。\n\n".repeat(5) });
const doc = buildHole({ title: "MCP 的基本结构", markdown: "## 如何连接工具？\n\nAnthropic 提出了 MCP。客户端和服务器使用 JSON-RPC 交换消息。\n\n" + "模型可以借助服务端读取资源并调用工具。\n\n".repeat(14), branches: [
  branch("Anthropic 与 MCP", "开放协议允许不同客户端连接同一服务。", "Anthropic"),
  branch("JSON-RPC 消息", "一次请求和一次响应通过 id 关联。", "JSON-RPC"),
  branch("工具的上下文开销", "不必将全部工具描述放进同一个请求。"),
  branch("资源和工具", "资源可读取，工具可调用。"),
  { title: "笔记", note: true, markdown: "怎么制作一个 MCP？" },
  branch("动手做一个服务器", "先实现一个返回本地时间的工具。"),
] });
for (const [i, node] of doc.nodes.entries()) {
  node.position = i === 0 ? { x: 0, y: 0 } : i < 3 ? { x: 590, y: (i - 1) * 350 } : { x: 0, y: 500 + (i - 3) * 350 };
}
function disjoint(cards) {
  for (const [i, a] of cards.entries()) for (const b of cards.slice(i + 1)) {
    assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, `${a.id} overlaps ${b.id}`);
  }
}
try {
  await seedConfiguredOpenRouter(context);
  await routeProvider(page, { streams: [["TITLE: 新的回答\n", "先定义第一个工具的用途。"]], onProviderCall: body => calls.push(body) });
  await page.goto(app.baseUrl, {waitUntil:"networkidle"});
  await importHoles(page, [doc]);
  await settled();
  await page.evaluate(() => document.fonts.ready);
  const before = await boxes();
  assert.deepEqual(before.map(({x,y}) => [x,y]), doc.nodes.map(n => [n.position.x, n.position.y]));
  await shot("before");
  const camera = await pose();
  assert.equal(await page.getAttribute("#t-tidy", "title"), "排列画布 · T");
  assert.equal((await page.textContent("#t-tidy")).trim(), "");
  await page.keyboard.press("t");
  const arranged = await boxes();
  assert.equal(await pose(), camera);
  assert.deepEqual(arranged[0], before[0]);
  assert.deepEqual([arranged.filter(b => b.x < 0).length, arranged.filter(b => b.x > 520).length].sort(), [2,3]);
  disjoint(arranged);
  await page.keyboard.press("Control+z");
  assert.deepEqual(await boxes(), before);
  assert.equal(await pose(), camera);
  await page.click("#t-tidy");
  assert.deepEqual(await boxes(), arranged);
  await page.keyboard.press("Shift+1");
  await settled();
  await shot("arranged");
  await waitForAsync(page, async expected => {
    const hole = await window.__rabbitholeTest.readStoredHole();
    return expected.every(b => hole.nodes.some(n => n.id === b.id && n.position.x === b.x && n.position.y === b.y));
  }, arranged);
  await page.reload({ waitUntil: "networkidle" });
  await waitForTestHook(page, "waitForCanvasViewSettled");
  await settled();
  assert.deepEqual(await boxes(), arranged);
  await page.click("#zoom-label");
  const viewport = page.locator("#viewport");
  await viewport.dispatchEvent("wheel", { ctrlKey: true, deltaY: -100, clientX: 800, clientY: 500 });
  assert.equal(await page.textContent("#zoom-label"), "110%");
  await viewport.dispatchEvent("wheel", { ctrlKey: true, deltaY: 100, clientX: 800, clientY: 500 });
  assert.equal(await page.textContent("#zoom-label"), "100%");
  await page.locator(".card.root").hover();
  await page.locator(".card.root .nc-handle").click();
  const input = page.locator(".card.root .nc-inner textarea");
  await input.fill("怎么制作一个 MCP？");
  await input.press("Enter");
  const answer = page.locator(".card", { hasText: "先定义第一个工具的用途" });
  await answer.waitFor();
  await settled();
  assert.equal(calls.length, 1);
  assert.equal(await page.textContent("#zoom-label"), "100%");
  assert.deepEqual((await boxes()).slice(0,7), arranged);
  disjoint(await boxes());
  const opening = await answer.boundingBox();
  assert.ok(opening.x >= 0 && opening.x + opening.width <= 1600 && opening.y >= 40 && opening.y < 900);
  await shot("answer");
  const subtree = buildHole({title: "原文", markdown: "一段说明", branches: [
    { title: "分支", markdown: "甲", children: [{title: "后代", markdown: "乙"}] }, {title: "旁支", markdown: "丙"},
  ]});
  await importHoles(page, [subtree]);
  await settled();
  const prior = await boxes();
  await page.locator(`.card[data-id="${prior[1].id}"] .card-more`).click();
  await page.click("#cm-arrange");
  const local = await boxes();
  assert.deepEqual(local.filter((_, i) => i !== 2), prior.filter((_, i) => i !== 2));
  assert.ok(local[2].x > local[1].x && local[2].y !== prior[2].y);
  disjoint(local);
  await page.click("#branch-undo [data-notice-action]");
  assert.deepEqual(await boxes(), prior);
  assert.deepEqual(errors, []);
} finally {
  await app.close();
}

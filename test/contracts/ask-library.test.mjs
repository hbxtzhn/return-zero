/** @protects bounded library evidence and citation mapping. */
import assert from "node:assert/strict";
import { buildIndex } from "../../src/web/related/search.js";
import { comparisonPassages, passages, parseAnswer, answerMessages, savedAnswer } from "../../src/web/related/answer.js";
import { buildHole } from "../support/knowledge-fixtures.mjs";

const holes = Array.from({ length: 10 }, (_, i) => buildHole({ title: `文档 ${i}`, markdown: `TCP 的拥塞控制 ${i}。${"长".repeat(1400)}` }));
const index = await buildIndex(holes, "");
const data = passages(index, "TCP拥塞控制如何工作？");
assert.equal(data.length, 6);
const pair = holes.slice(3,5).map(h => ({holeId:h.hole_id,nodeId:h.root_id,hint:"TCP 拥塞控制"}));
assert.deepEqual(comparisonPassages(index,pair).map(s=>s.nodeId),pair.map(item=>item.nodeId),
  "terms shared across the library must still rank positively inside each selected document");
assert.ok(data.every(entry => entry.passage.length <= 900));
assert.equal(passages(index, "TCPdump").length, 0);
const messages = answerMessages("What is TCP?", data, true);
assert.deepEqual(Object.keys(JSON.parse(messages[1].content).sources[0]), ["id", "title", "passage"]);
const answer = parseAnswer("Example [1] and [3], [1], [0], [99].", data);
assert.deepEqual(answer.cited, [1, 3]);
const result = savedAnswer(answer, data, true);
assert.equal(result.links.length, 2);
assert.equal(result.links[1].nodeId, data[2].nodeId);
assert.equal(result.links[0].passage.length, 160);
assert.doesNotMatch(result.markdown, /99/);
const fallback = savedAnswer(parseAnswer("Insufficient evidence [99].", data), data, true);
assert.ok(fallback.links.every(link => link.type === "检索资料"));
assert.throws(() => parseAnswer("[0][1]", data), /empty_answer/);
const codeAnswer = [
  "用 `queue[0]` 取首项，**`queue[1]` 是第二项**。也可以访问 matrix[0][2]。",
  "```js\nconst test = [1];\n```",
  "~~~python\nxs = [3]\n~~~",
  "**依据[2]** [4][5]。[99]",
].join("\n\n");
const parsedCode = parseAnswer(codeAnswer, data);
assert.deepEqual(parsedCode.cited, [2, 4, 5]);
assert.equal(parsedCode.parts.map(p => p.text ?? `[${p.number}]`).join(""), codeAnswer.replace("[99]", ""));
assert.deepEqual(parseAnswer("访问 `xs[1]` 和 tasks[2]。", data).cited, []);
const numbered = parseAnswer("[1]: Reno\r\n[2]: BBR", data);
assert.deepEqual(numbered.cited, [1, 2]);
assert.equal(numbered.parts.map(p => p.text ?? `[${p.number}]`).join(""), "[1]: Reno\n[2]: BBR");

const canvas = buildHole({ title: "画布缩放实现走读", markdown: [
  "# 画布缩放实现走读", "## 输入", "- `e.ctrlKey` 决定滚轮缩放还是平移。", "## 比例",
  "公式为 $s=2$，步进取决于 `e.deltaY`。", "## 调度", "`requestAnimationFrame` 检查 `MIN_SCALE`。",
].join("\n\n") });
const mdn = buildHole({ title: "Element: wheel event", markdown: "*Source: MDN*\n\n- A wheel event need not cause scrolling." });
const fixture = await buildIndex([canvas, mdn], "");
const found = passages(fixture, "对比 MDN wheel event 与画布缩放，ctrlKey 和 deltaY 有何作用？");
assert.deepEqual(new Set(found.map(s => s.nodeId)), new Set([canvas.root_id, mdn.root_id]));
assert.equal(found.length, 3);
assert.ok(found.some(s => s.passage.startsWith("e.ctrlKey") && s.title.includes("输入")));
assert.ok(found.some(s => s.passage.includes("e.deltaY")));
assert.equal(passages(fixture, "Animation")[0].nodeId, canvas.root_id);
assert.match(passages(fixture, "MIN_SCALE")[0].passage, /MIN_SCALE/);
const saved = savedAnswer(parseAnswer("[1] 和 [2] 和 [3]", found), found, false);
assert.equal(saved.links.length, 2);
assert.equal(saved.links.find(l => l.nodeId === canvas.root_id).citations.length, 2);
assert.match(saved.markdown, /&cite=3/);

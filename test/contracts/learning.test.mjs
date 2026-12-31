/** @protects Local selection windows, compact lineage and opt-in streamed follow-up suggestions. */
import assert from "node:assert/strict";
import { buildAnswerMessages } from "../../src/core/prompts/answering-v1.js";
import { buildExplainerMessages } from "../../src/core/prompts/explainer-v1.js";
import { explorationStream, questionKey, questionsOf, studyIndex, withExploration } from "../../src/web/provider/exploration.js";
import { resolveReference, sentReferences } from "../../src/web/transport/study-references.js";
import { recapInput, recapPath } from "../../src/web/recap.js";
import { documentContext } from "../../src/web/transport/document-context.js";
import { siblingContext } from "../../src/web/transport/sibling-context.js";

const text = "A near match. ctrlKey\n" + "padding ".repeat(8100) + "Exact scope: ctrlKey triggers zoomAt.\n" + "tail ".repeat(1300);
const context = { goal: "Understand canvas zoom", parent_markdown: text, selected_text: "ctrlKey", anchor: { offset_start: text.lastIndexOf("ctrlKey") - 40 },
  ancestors: [{ title: "Root", markdown: "irrelevant ".repeat(100) + "Start from camera math.", via: "camera math" }],
  parent_question: "What is a viewport?", question: "Why here?" };
const packed = buildAnswerMessages(context, { tokenBudget: 2000 })[1].content;
assert.ok(packed.length <= 8000);
assert.match(packed, /Understand canvas zoom/);
assert.match(packed, /What is a viewport/);
assert.match(packed, /Start from camera math/);
assert.match(packed, /Exact scope: ctrlKey triggers zoomAt/);
assert.doesNotMatch(packed, /A near match/);
const sibling = { id: "a", parent_id: "root", title: "Redis IO", status: "answered", origin: { question: "Redis IO?" }, markdown: "use epoll" };
assert.equal(siblingContext(new Map([sibling, { ...sibling, id: "b", status: "pending", markdown: "partial" },
  { ...sibling, id: "c", origin: { kind: "note" }, markdown: "personal note" }, { ...sibling, id: "d", parent_id: "other", markdown: "unrelated" }].map(n => [n.id, n])),
  { id: "e", parent_id: "root", origin: { question: "Redis vs Kafka?" } }), "Redis IO — use epoll");
const earlier = { ...sibling, id: "earlier", parent_id: "elsewhere", title: "缓存策略", origin: { question: "存储选择" }, markdown: "内容。".repeat(220) + "Redis 支持按键设置过期时间。" };
const branch = { id: "new", parent_id: "login", origin: { selected_text: "Redis", question: "为何放在这里？" } };
const canvas = new Map([earlier, { id: "elsewhere" }, { ...sibling, id: "login", markdown: "parent already provided" },
  { ...sibling, id: "note", origin: { kind: "note" }, markdown: "Redis personal note" },
  { ...sibling, id: "src", extensions: { github: { path: "redis.ts" } }, markdown: "Redis raw file" },
  { ...sibling, id: "partial", status: "pending", markdown: "Redis partial" }].map(n => [n.id, n]));
const related = siblingContext(canvas, branch);
assert.match(related, /Redis 支持按键设置过期时间/);
assert.doesNotMatch(related, /parent already|personal note|raw file|partial/);
const prompt = buildAnswerMessages({ ...context, related_branches: related });
assert.match(prompt[0].content, /study history/);
assert.match(prompt[1].content, /Redis 支持按键设置过期时间/);
earlier.markdown = "完全不同的内容";
assert.equal(siblingContext(canvas, branch), "");
earlier.markdown = "Redis 更新后的解释";
assert.match(siblingContext(canvas, branch), /更新后/);
canvas.delete(earlier.id);
assert.equal(siblingContext(canvas, branch), "");
assert.equal(questionKey("Ｒｅｄｉｓ如何淘汰？"), questionKey("Redis 如何淘汰?"));
assert.notEqual(questionKey("How to access a b?"), questionKey("How to access ab?"));
assert.notEqual(questionKey("调用 getURL？"), questionKey("调用 getUrl？"));
assert.notEqual(questionKey("a ? b : c ?"), questionKey("a b : c ?"));
const article = { id: "article", markdown: "# 教程\n\n## 起点\n\n" + "背景。".repeat(17000) + "\n\n## 第三章\n\n### 多头注意力\n\n分头投影后拼接。\n\n$$W_0=42$$\n\n## 附录\n\n无关材料" };
const deep = [article, { origin: { selected_text: "多头注意力" } }, ...Array.from({ length: 10 }, () => ({ title: "矩阵" }))];
const find = question => documentContext(article, deep, { question }, true);
assert.deepEqual(find("原文的多头注意力讲了什么？").map(p => p.text), ["分头投影后拼接。", "$$W_0=42$$"]);
assert.equal(find("这个在原文哪里？")[0].section, "第三章 › 多头注意力");
assert.deepEqual(find("原文提到过随机森林吗？"), []);
assert.equal(documentContext(article, deep, { question: "讲讲内存管理" }, false), undefined);
article.markdown = "## 多头注意力\n\n改为四组。";
assert.equal(find("原文的多头注意力")[0].text, "改为四组。");
const pdf = { id: "pdf", markdown: "上页内容卷积核步长为二。", extensions: { pdf: { version: 2, page_count: 2,
  source: { asset: "manual.pdf", sha256: "a".repeat(64), byte_length: 1024 }, pages: [1, 2].map(n => ({ n, view: [0, 0, 600, 800] })),
  lines: [{ p: 1, s: 0, e: 4 }, { p: 2, s: 4, e: 12 }] } } };
const hit = documentContext(pdf, [pdf], { question: "原文第2页的卷积核？" }, true)[0];
assert.equal(hit.page, 2);
assert.equal(hit.text, "卷积核步长为二。");
assert.deepEqual(documentContext(pdf, [pdf], { question: "第8页" }, true), []);
const marker = '\n<!--return-zero-next: ["Why zoom?", "WHY ZOOM？", "还有什么边界？", "<b>oops</b>?"] -->';
async function collect(chunks) {
  let answer = "", questions = [];
  for await (const s of explorationStream(chunks, q => { questions = q; })) answer += s;
  return { answer, questions };
}
const short = "只用两句话回答，不要推荐追问。";
for (const build of [() => buildExplainerMessages({ question: short, language: "zh" }),
  () => buildAnswerMessages({ ...context, question: short }, { language: "zh" })]) {
  const plain = build();
  assert.deepEqual(withExploration(build(), undefined), plain);
  const [system, user] = withExploration(build(), () => {});
  assert.deepEqual(user, plain[1]);
  assert.ok(system.content.startsWith(plain[0].content));
  assert.match(system.content, /up to three[\s\S]*parent problem[\s\S]*no follow-ups[\s\S]*Omit the entire line/);
  assert.ok(system.content.endsWith('<!--return-zero-next: {"summary":"…","concepts":[],"coverage":[],"questions":[]} -->'));
}
assert.deepEqual(await collect(["第一句。", "第二句。"]), { answer: "第一句。第二句。", questions: [] });
assert.deepEqual(await collect(['正文\n<!--return-zero-next: ["怎么验证？"] -->']), { answer: "正文", questions: ["怎么验证？"] });
for (let i = 0; i < marker.length; i++) {
  assert.deepEqual(await collect(["Body" + marker.slice(0, i), marker.slice(i)]), { answer: "Body", questions: ["Why zoom?", "还有什么边界？"] });
}
assert.equal((await collect(["Body\n<!--return-zero-next: bad JSON -->"])).answer, "Body");
assert.equal((await collect(["Body\n<!--return-zero-next: ["])).answer, "Body");
assert.equal((await collect(["```html" + marker, "\n```\nAnswer"])).answer, "```html" + marker + "\n```\nAnswer");
const info = { summary: "点积刻画方向关系。", concepts: ["点积", "点积", "不在正文"], coverage: ["intuition", "mastered"], questions: ["怎么推导？"] };
const trailer = `\n<!--return-zero-next: ${JSON.stringify(info)} -->`;
const body = "点积刻画方向关系。";
for (let i = 1; i < trailer.length; i++) {
  let parsed, answer = "";
  for await (const s of explorationStream([body + trailer.slice(0, i), trailer.slice(i)], (q, raw) => { parsed = studyIndex(raw, body); assert.deepEqual(q, info.questions); })) answer += s;
  assert.equal(answer, body);
  assert.deepEqual(parsed, { summary: body, concepts: ["点积"], coverage: ["intuition"] });
}
assert.equal(studyIndex(info, "已改成无关概念"), undefined);
const lesson = { ...sibling, title: "向量", markdown: body, extensions: { study: { index: info } } };
const dot = { ...branch, parent_id: "root", origin: { selected_text: "点积" } };
assert.match(siblingContext(new Map([[lesson.id, lesson]]), dot), /向量 \[intuition\] — 点积刻画方向关系/);
lesson.markdown = "例如点积可以用于比较方向。";
assert.match(siblingContext(new Map([[lesson.id, lesson]]), dot), /\[example\]/);
const references = [];
const cards = new Map();
cards.set("root", { ...article, status: "answered", id: "root" });
cards.set(lesson.id, lesson);
const related_branches = siblingContext(cards, dot, references);
const state = { root_id: "root", nodes: cards };
const input = { study_mode: "source", related_branches, history_locations: references,
  document_passages: find("原文的多头注意力"), question: "检查原文", parent_markdown: "背景" };
const retained = [];
buildAnswerMessages({ ...input, onExcerpts: excerpts => retained.push(excerpts) });
const sent = sentReferences(input, retained[0]);
assert.ok(sent);
assert.equal(sent.links.length, 2);
assert.equal(resolveReference(state, sent.links[0]).passage, "改为四组。");
assert.match(resolveReference(state, sent.links[1]).passage, /例如点积/);
assert.equal(sentReferences(input, { original: "", history: "" }), undefined);
const path = recapPath(cards, lesson.id);
assert.equal(path.length, 2);
assert.equal(JSON.parse(recapInput(path, "我的解释", false)[1].content).attempt, "我的解释");
assert.equal(recapPath(new Map([...cards, ["root", { ...lesson, id: "root", parent_id: null, origin: { kind: "note" } }]]), lesson.id).length, 1);
lesson.markdown = "编辑后内容";
assert.equal(resolveReference(state, sent.links[1]), undefined);
cards.delete("root");
assert.equal(resolveReference(state, sent.links[0]), undefined);
assert.deepEqual(questionsOf(["bad", 123, "https://example.org?", "\n\n", "x".repeat(200) + "?"]), []);

/** @protects MCP token isolation and retired routes, concurrent notes, dated and paged searches, restoring files, and keeping branch marks on their words. */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { loadServerConfig } from "../../src/server/config.js";
import { buildHole, renderedText } from "../support/knowledge-fixtures.mjs";
import { connectMcp } from "../support/mcp-client.mjs";
import { TEST_ADMIN_KEY, startServerHost } from "../support/server-host.mjs";

const AGENT_TOKEN = "test-agent-".repeat(4);
const auth = { Authorization: `Bearer ${AGENT_TOKEN}` };
const admin = { Authorization: `Bearer ${TEST_ADMIN_KEY}` };
const TOPIC = {
  title: "向量索引入门",
  markdown: "向量索引用来找相近的内容。\n\n来源：[示例](https://example.com/a)",
  tags: ["数据库"],
};

let clock = Date.parse("2026-12-30T03:40:00.000Z");
const host = await startServerHost({ env: { AGENT_TOKEN }, now: () => clock });
const agent = await connectMcp(host.baseUrl, AGENT_TOKEN);

try {
  await verifyTokenIsSeparate();
  const topic = await verifyCreate();
  await verifyFindAndRead();
  await verifyDeleteAndRestore(topic.document_id);
  await verifyMarksFollowTheirWords();
  console.log("MCP document verification passed");
} finally {
  await agent.close();
  await host.close();
  await fs.rm(host.dataDir, { recursive: true, force: true });
}

/** @param {string} pathname @param {RequestInit} [init] */
function call(pathname, init = {}) {
  return fetch(`${host.baseUrl}${pathname}`, { headers: auth, ...init });
}

async function verifyTokenIsSeparate() {
  assert.throws(() => loadServerConfig({ ADMIN_KEY: TEST_ADMIN_KEY, AGENT_TOKEN: "too-short" }), /at least 32/);
  assert.throws(() => loadServerConfig({ ADMIN_KEY: AGENT_TOKEN, AGENT_TOKEN }), /must differ/);
  for (const headers of [auth, {}]) {
    assert.equal((await call("/api/agent/cards", { headers })).status, 404);
    assert.equal((await call("/api/agent/chat/completions", { method: "POST", headers })).status, 404);
  }
  for (let attempt = 0; attempt < 8; attempt += 1) {
    assert.equal((await call("/mcp", { method: "POST", headers: { Authorization: "Bearer wrong" } })).status, 401);
  }
  const status = await call("/api/status", { headers: admin });
  assert.equal(status.status, 200, "wrong agent tokens never lock the owner out");
  assert.equal((await status.json()).unlocked, true);
  assert.equal((await call("/api/admin/llm-config")).status, 401, "an agent cannot open the server settings");
  assert.equal((await call("/api/admin/password", { method: "PUT", body: JSON.stringify({ password: "another-long-password" }) })).status, 401);
}

async function verifyCreate() {
  const answers = await Promise.all([agent.done("create_document", TOPIC), agent.done("create_document", TOPIC)]);
  assert.equal(answers.filter((answer) => answer.includes("已经有这篇")).length, 1);
  const urls = answers.map((answer) => String(answer.split("\n").at(-1)));
  assert.equal(urls[0], urls[1]);
  const document_id = new URL(String(urls[0])).pathname.slice(1);
  const first = await agent.read("read_document", { document_id });
  assert.deepEqual(first.tags, ["待学习", "数据库"]);
  assert.deepEqual(first.items.map((/** @type {any} */ card) => [card.kind, card.status, card.by_agent]), [["document", "answered", true]]);
  assert.equal(first.items[0].markdown, undefined);
  assert.equal(first.items[0].question, null);
  assert.ok((await agent.call("read_document", { document_id, card_id: "missing" })).isError);
  for (const bad of [{ markdown: " " }, { title: "" }, { tags: "数据库" }]) {
    assert.ok((await agent.call("create_document", { ...TOPIC, ...bad })).isError);
  }
  const listed = await (await call("/api/holes", { headers: {} })).json();
  assert.equal(listed.length, 1, "the topic is an ordinary document in the public library");
  const hole = await host.storage.loadHole(first.document_id);
  assert.equal(hole.nodes.at(0).extensions.study.goal, TOPIC.title, "agent text is an explanation, not a source to cite");
  return first;
}

async function verifyFindAndRead() {
  const find = (/** @type {Record<string, unknown>} */ params) => agent.read("find_cards", params);
  await host.storage.saveHole(buildHole({
    title: "倒排索引", markdown: "倒排索引的正文。",
    branches: [{ title: "为什么快", question: "倒排索引为什么快？", markdown: "因为先查词。" }],
  }));
  clock += 60 * 60 * 1000;
  await agent.done("create_document", { title: "HTTP/3", markdown: "HTTP/3 用 QUIC。" });

  const own = await find({ query: "倒排索引" });
  assert.equal(own.total, 2);
  assert.ok(own.items.every((/** @type {any} */ item) => !item.by_agent), "the owner's cards are told apart");
  assert.deepEqual(own.items.map((/** @type {any} */ item) => item.kind).sort(), ["document", "question"]);

  const later = await find({ from: "2026-12-30T12:00:00+08:00" });
  assert.deepEqual(later.items.map((/** @type {any} */ item) => item.title), ["HTTP/3"], "times honor their zone");
  const earlier = await find({ from: "2026-12-30T11:00:00+08:00", to: "2026-12-30T12:00:00+08:00" });
  assert.equal(earlier.total, 1);
  assert.equal((await find({ from: "2027-01-01T00:00:00Z" })).total, 0);
  assert.equal((await find({ query: "待学习" })).total, 2, "tags are searchable");
  assert.equal((await find({ query: "quic http" })).total, 1, "every word must match, in any case");

  for (const bad of [{ to: "2026-12-30T00:00:00" }, { offset: -1 }]) assert.ok((await agent.call("find_cards", bad)).isError);
  await host.storage.saveHole(buildHole({
    title: "分页", markdown: "分页示例",
    branches: Array.from({ length: 22 }, (_, n) => ({ title: `分页 ${n}`, question: `问题 ${n}`, markdown: "答。" })),
  }));
  const page = await find({ query: "分页" });
  assert.ok(page.next_offset);
  const rest = await find({ query: "分页", offset: page.next_offset });
  assert.equal(new Set([...page.items, ...rest.items].map((item) => item.card_id)).size, 23, "pages do not overlap");
}

/** @param {string} id */
async function verifyDeleteAndRestore(id) {
  const bytes = Uint8Array.of(1, 2, 3);
  await host.storage.putAsset(id, "figure.png", bytes);
  const before = await host.storage.loadHole(id);
  const versions = () => agent.read("list_versions", { document_id: id });
  const { title, version } = await agent.read("read_document", { document_id: id });
  const seen = { document_id: id, current_title: title, version };
  assert.equal((await versions()).total, 0);
  /** @type {Array<[string, object]>} */
  const invalid = [
    ["add_card", { question: "问", markdown: "答", parent_id: "missing", parent_title: "上级" }],
    ["add_card", { question: "问" }], ["update_card", { card_id: "missing", new_title: "x" }],
    ["update_document", {}], ["update_document", { new_title: "" }], ["update_document", { tags: "数据库" }],
  ];
  for (const [name, args] of invalid) assert.ok((await agent.call(name, { ...seen, ...args })).isError);
  assert.equal((await versions()).total, 0, "a refused change keeps nothing");
  await agent.done("delete_document", seen);
  assert.ok((await agent.call("delete_document", seen)).isError);
  assert.equal(await host.storage.getAsset(id, "figure.png"), null);
  assert.deepEqual((await versions()).items.map((/** @type {any} */ item) => item.saved_at), [before.updated_at]);
  const old = { document_id: id, title, saved_at: before.updated_at };
  await agent.done("restore_version", old);
  const after = await host.storage.loadHole(id);
  assert.deepEqual(after.nodes, before.nodes);
  assert.ok(after.updated_at > before.updated_at, "an open page notices the change");
  assert.deepEqual(new Uint8Array(await host.storage.getAsset(id, "figure.png")), bytes, "files come back too");
  await agent.done("restore_version", { ...old, version: (await versions()).current.version });
  assert.deepEqual((await versions()).items.map((/** @type {any} */ item) => item.saved_at), [after.updated_at, before.updated_at]);
  for (const saved_at of ["nonsense", "2020-01-01T00:00:00.000Z"]) {
    assert.ok((await agent.call("restore_version", { ...old, saved_at, version })).isError);
  }
}

async function verifyMarksFollowTheirWords() {
  const hole = buildHole({
    title: "红黑树", markdown: "插入后，红黑树会旋转。",
    branches: [
      { quote: "红黑树", title: "定义", question: "这是什么？", markdown: "一种平衡树。" },
      { quote: "旋转", title: "旋转", question: "怎么转？", markdown: "交换父子。" },
    ],
  });
  await host.storage.saveHole(hole);
  const markdown = "先看 **背景** & 约定。\n\n插入后，红黑树会变色。";
  const target = { document_id: hole.hole_id, card_id: hole.root_id };
  const { title, version } = await agent.read("read_document", target);
  const changed = await agent.done("update_card", { ...target, current_title: title, version, markdown });
  assert.match(changed, /有 1 处划词标记/);
  const stored = await host.storage.loadHole(hole.hole_id);
  const [kept, lost] = stored.nodes.slice(1).map((/** @type {any} */ node) => node.origin.anchor);
  assert.equal(renderedText(markdown).slice(kept.offset_start, kept.offset_end), "红黑树");
  assert.equal(lost, null, "words that are gone lose their mark, not their card");
}

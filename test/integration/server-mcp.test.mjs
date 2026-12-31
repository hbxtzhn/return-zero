/** @protects the /mcp entry: closed without its token, tools that explain and label themselves, whole links, answers that fit, and changes refused unless the target's title and version are still what the owner was shown. */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildHole } from "../support/knowledge-fixtures.mjs";
import { connectMcp } from "../support/mcp-client.mjs";
import { TEST_ADMIN_KEY, startServerHost } from "../support/server-host.mjs";

const AGENT_TOKEN = "test-agent-".repeat(4);
const EFFECTS = {
  find_cards: "read", read_document: "read", list_versions: "read",
  import_link: "write", create_document: "write", add_card: "write",
  update_document: "destroy", update_card: "destroy", delete_document: "destroy", delete_card: "destroy", restore_version: "destroy",
};

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rabbithole-mcp-it-"));
let host = await startServerHost({ dataDir });
assert.equal((await post({ jsonrpc: "2.0", id: 1, method: "tools/list" })).status, 404, "no AGENT_TOKEN: the entry does not exist");
await host.close();
host = await startServerHost({ dataDir, env: { AGENT_TOKEN } });
const agent = await connectMcp(host.baseUrl, AGENT_TOKEN);

try {
  await verifyEntry();
  await verifyTools();
  await verifyReading();
  await verifyLongAnswers();
  await verifyChanges();
  await verifyDeletingAndRestoring();
  console.log("MCP entry verification passed");
} finally {
  await agent.close();
  await host.close();
  await fs.rm(dataDir, { recursive: true, force: true });
}

/** @param {unknown} body @param {Record<string, string>} [headers] @param {string} [method] */
function post(body, headers = {}, method = "POST") {
  return fetch(`${host.baseUrl}/mcp`, {
    method,
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${AGENT_TOKEN}`, ...headers },
    ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
  });
}

async function verifyEntry() {
  const list = { jsonrpc: "2.0", id: 1, method: "tools/list" };
  for (const Authorization of ["", "Bearer wrong", `Bearer ${TEST_ADMIN_KEY}`]) assert.equal((await post(list, { Authorization })).status, 401);
  assert.equal((await post(null, {}, "GET")).status, 405);
  assert.equal((await post([list, list])).status, 400, "no batches");
  const answer = await post(list);
  assert.equal(answer.status, 200);
  assert.match(String(answer.headers.get("content-type")), /^application\/json/);
  assert.equal(answer.headers.get("mcp-session-id"), null, "no session");
}

async function verifyTools() {
  const { tools } = await agent.client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name).sort(), Object.keys(EFFECTS).sort());
  for (const tool of tools) {
    const effect = EFFECTS[/** @type {keyof typeof EFFECTS} */ (tool.name)];
    assert.match(tool.name, /^\w{1,40}$/);
    assert.match(String(tool.title), /\p{Script=Han}/u);
    assert.match(String(tool.description), /\p{Script=Han}/u);
    assert.equal(tool.annotations?.readOnlyHint, effect === "read", tool.name);
    assert.equal(tool.annotations?.destructiveHint, effect === "destroy", tool.name);
    assert.equal(tool.inputSchema.type, "object");
    for (const [name, property] of Object.entries(tool.inputSchema.properties ?? {})) {
      assert.ok(/** @type {any} */ (property).description, `${tool.name}.${name} is explained`);
    }
  }
  const unknown = await agent.call("find_cards", { text: "x" });
  assert.ok(unknown.isError);
  assert.match(unknown.text, /不支持 text/);
}

/** @param {string} title @param {string} markdown */
async function create(title, markdown) {
  const text = await agent.done("create_document", { title, markdown });
  const url = String(text.split("\n").at(-1));
  assert.ok(url.startsWith(`${host.baseUrl}/`), "the answer carries a whole link");
  return url.slice(host.baseUrl.length + 1);
}

async function verifyReading() {
  const id = await create("向量索引", "用来找相近的内容。");
  assert.match(await agent.done("create_document", { title: "向量索引", markdown: "用来找相近的内容。" }), /已经有这篇/);
  assert.equal((await host.storage.listHoles()).length, 1, "the same note twice is one document");

  const found = await agent.read("find_cards", { query: "相近" });
  assert.equal(found.total, 1);
  const [card] = found.items;
  assert.equal(card.url, `${host.baseUrl}/${id}#card=${card.card_id}`);
  const outline = await agent.read("read_document", { document_id: id });
  assert.deepEqual(outline.tags, ["待学习"]);
  assert.equal(outline.url, `${host.baseUrl}/${id}`);
  assert.equal((await agent.read("read_document", { document_id: id, card_id: card.card_id })).markdown, "用来找相近的内容。");
  assert.ok((await agent.call("read_document", { document_id: "calm-fox-000000" })).isError);
  assert.match((await agent.call("find_cards", { from: "2026-12-30" })).text, /带时区/);

  const proxied = await connectMcp(host.baseUrl, AGENT_TOKEN, { "X-Forwarded-Proto": "https" });
  assert.ok((await proxied.read("read_document", { document_id: id })).url.startsWith("https:"), "behind an HTTPS proxy links are HTTPS");
  await proxied.close();
}

async function verifyLongAnswers() {
  const id = await create("长文", Array.from({ length: 2500 }, (_, n) => `第 ${n} 行 "引号" 😀`).join("\n"));
  const hole = await host.storage.loadHole(id);
  let text = "";
  for (let offset = 0; offset !== null;) {
    const part = await agent.read("read_document", { document_id: id, card_id: hole.root_id, offset });
    assert.equal(part.characters, hole.nodes.at(0).markdown.length);
    text += part.markdown;
    offset = part.next_offset;
  }
  assert.equal(text, hole.nodes.at(0).markdown, "the parts make up the whole text");

  const wide = buildHole({
    title: "很多卡片", markdown: "开头。",
    branches: Array.from({ length: 90 }, (_, n) => ({ title: `卡片 ${n}`, question: `问题 ${n} ${"长".repeat(400)}`, markdown: "答。" })),
  });
  await host.storage.saveHole(wide);
  const ids = [];
  for (let offset = 0; offset !== null;) {
    const part = await agent.read("read_document", { document_id: wide.hole_id, offset });
    ids.push(...part.items.map((/** @type {any} */ item) => item.card_id));
    offset = part.next_offset;
  }
  assert.deepEqual(ids, wide.nodes.map((/** @type {any} */ node) => node.id), "the pages list every card once");
}

/** The change is refused and leaves the document and its versions alone. @param {string} name @param {any} args @param {RegExp} [reason] */
async function refused(name, args, reason = /没有改动.*重新读取/) {
  const state = async () => JSON.stringify([await host.storage.loadHole(args.document_id), await host.storage.listBackups(args.document_id)]);
  const before = await state();
  const answer = await agent.call(name, args);
  assert.ok(answer.isError, `${name}: ${answer.text}`);
  assert.match(answer.text, reason);
  assert.equal(await state(), before, `${name} changed nothing`);
}

/** @param {string} document_id @param {string} [card_id] */
async function seen(document_id, card_id) {
  const { title, version } = await agent.read("read_document", { document_id, ...(card_id ? { card_id } : {}) });
  return { document_id, ...(card_id ? { card_id } : {}), current_title: title, version };
}

async function verifyChanges() {
  const id = await create("跳表", "跳表有很多层。");
  const hole = await host.storage.loadHole(id);
  const root = String(hole.root_id);
  const first = await seen(id);
  const firstCard = await seen(id, root);

  // What a page does when the owner only looks: the time of opening, and where the card sits.
  const [node] = hole.nodes;
  node.extensions = { ...node.extensions, attention: { seen_at: Date.now() } };
  node.position = { x: 40, y: 50 };
  node.view = { .../** @type {object} */ (node.view), collapsed: true };
  await host.storage.saveHole(hole);
  assert.deepEqual(await seen(id), first, "looking at a document does not change its version");
  assert.deepEqual(await seen(id, root), firstCard);

  const card = { question: "几层？", markdown: "十几层。" };
  await refused("add_card", { ...first, ...card, current_title: "别的" });
  await refused("add_card", { ...first, ...card, version: "0".repeat(16) });
  await refused("add_card", { ...first, ...card, parent_id: root, parent_title: "别的" });
  await refused("add_card", { ...first, ...card, parent_id: root }, /一起填写/);
  await refused("add_card", { document_id: id, ...card }, /缺少 current_title.*缺少 version/);
  const added = await agent.done("add_card", { ...first, ...card });
  await refused("add_card", { ...first, ...card });
  const child = String(decodeURIComponent(String(added.split("#card=").at(-1))));
  const addedCard = (await host.storage.loadHole(id)).nodes.at(1);
  assert.equal(addedCard.id, child, "the link opens the new card");
  assert.deepEqual([addedCard.parent_id, addedCard.status, addedCard.extensions.agent.created], [root, "answered", true]);

  const beforeEdit = await seen(id, child);
  await refused("update_card", { ...beforeEdit, current_title: "别的", markdown: "新" });
  await refused("update_card", beforeEdit, /至少填一个/);
  await agent.done("update_card", { ...beforeEdit, markdown: "通常不到十层。" });
  assert.equal((await host.storage.loadHole(id)).nodes.at(1).markdown, "通常不到十层。");
  await refused("update_card", { ...beforeEdit, markdown: "又改" });

  // A branch added after the owner looked would be deleted unseen.
  const beforeBranch = await seen(id, child);
  await agent.done("add_card", { ...await seen(id), question: "为什么？", markdown: "层高点少。", parent_id: child, parent_title: beforeBranch.current_title });
  assert.equal((await host.storage.loadHole(id)).nodes.at(-1).parent_id, child);
  await refused("delete_card", beforeBranch);
  await refused("delete_card", await seen(id, root), /开头卡片/);
  await agent.done("delete_card", await seen(id, child));
  assert.equal((await host.storage.loadHole(id)).nodes.length, 1, "the card went with its branch");

  const beforeRename = await seen(id);
  assert.match(await agent.done("update_document", { ...beforeRename, new_title: "跳跃表", tags: ["数据结构"] }), /《跳跃表》/);
  assert.deepEqual((await agent.read("read_document", { document_id: id })).tags, ["数据结构"]);
  assert.equal((await host.storage.loadHole(id)).nodes.at(0).title, "跳跃表");
  assert.equal((await agent.read("list_versions", { document_id: id })).total, 5, "each successful change keeps the version before it");
  await refused("update_document", { ...beforeRename, new_title: "又改" });
  await refused("delete_document", beforeRename);

  // Of two answers to the same reading, only one can win.
  const both = await seen(id);
  const answers = await Promise.all(["甲", "乙"].map((new_title) => agent.call("update_document", { ...both, new_title })));
  assert.deepEqual(answers.map((answer) => answer.isError).sort(), [false, true]);
}

async function verifyDeletingAndRestoring() {
  const id = await create("布隆过滤器", "可能误报。");
  await agent.done("update_document", { ...await seen(id), new_title: "布隆" });
  await agent.done("delete_document", await seen(id));
  assert.equal(await host.storage.loadHole(id), null);

  const gone = await agent.read("list_versions", { document_id: id });
  assert.equal(gone.current, null);
  assert.deepEqual(gone.items.map((/** @type {any} */ item) => item.title), ["布隆", "布隆过滤器"]);
  const old = { document_id: id, saved_at: gone.items.at(1).saved_at, title: "布隆过滤器" };
  await refused("restore_version", { ...old, title: "布隆" });
  await agent.done("restore_version", old);
  await refused("restore_version", old);
  const { current } = await agent.read("list_versions", { document_id: id });
  assert.equal(current.title, "布隆过滤器");
  assert.equal(current.version, (await seen(id)).version);
  await agent.done("restore_version", { ...old, saved_at: gone.items.at(0).saved_at, title: "布隆", version: current.version });
  assert.equal((await host.storage.loadHole(id)).title, "布隆");

  // The same note may be made again after it was deleted.
  await agent.done("delete_document", await seen(id));
  const again = await create("布隆过滤器", "可能误报。");
  assert.notEqual(again, id, "a new document, so the old one's versions stay its own");
}

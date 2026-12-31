/** @protects Context ranking, explicit cross-document relations and old documents. */
import assert from "node:assert/strict";
import { relationsOf } from "../../src/core/hole/relations.js";
import { buildIndex, relatedCards } from "../../src/web/related/search.js";
import { createLibrary } from "../../src/web/library.js";

{
  let docs = [doc("first", "One", "sample"), doc("second", "Two", "another")];
  const library = createLibrary({ loadLibrary: async () => docs });
  const first = await library.searchIndex();
  assert.equal(await library.searchIndex(), first, "one store shares its search index");
  assert.ok(first.searchable[0].heading.includes("网络"), "manual tags are searchable");
  docs = [docs[0], doc("second", "Updated", "replacement")];
  const changed = await library.searchIndex();
  assert.equal(changed.records[0], first.records[0]);
  assert.equal(changed.records[1].title, "Updated");
  docs = [];
  assert.equal((await library.searchIndex()).records.length, 0);
}

function doc(id, title, markdown, links = []) {
  return { hole_id: id, root_id: "root", title, nodes: [{ id: "root", title, markdown, extensions: { tags: ["网络"], knowledge_links: links } }] };
}
const sender = doc("mine", "网络", "TCP 的拥塞窗口");
const handshake = doc("first", "TCP 三次握手", "TCP 建立连接时的序列号。");
const control = doc("second", "TCP 拥塞控制", "TCP 如何调整拥塞窗口。\n慢启动。");
const alias = doc("third", "网络传输", "传输控制协议（TCP）");
const index = await buildIndex([sender, handshake, control, alias, doc("fourth", "IP", "传输控制协议"),
  doc("fifth", "TCPdump", "Packet debugging"), doc("sixth", "标签相同", "无关主题")], "mine");
const origin = { holeId: "mine", node: sender.nodes[0], selection: "TCP" };
const hits = relatedCards(index, { ...origin, context: "TCP 如何调整拥塞窗口" });
assert.equal(hits[0].entry.holeId, "second");
assert.equal(relatedCards(index, { ...origin, context: "TCP 三次握手的序列号" })[0].entry.holeId, "first");
assert.equal(hits.length, 4, "same tags, current document and substring matches are insufficient");
assert.match(hits.find((r) => r.entry.holeId === "fourth")?.reason || "", /别名/);
assert.deepEqual(relatedCards(index, { ...origin, selection: "PostgreSQL" }), []);
assert.equal(relatedCards(index, { ...origin, query: "Packet" })[0].entry.holeId, "fifth");
const link = { holeId: "sixth", nodeId: "root", type: "自定义", quote: "TCP" };
const node = { ...origin.node, extensions: { knowledge_links: [null, {}, link, link] } };
assert.deepEqual(relationsOf(node), [link]);
assert.deepEqual(relationsOf({}), []);
assert.equal(relatedCards(index, { ...origin, node })[0].link?.type, "自定义");
assert.deepEqual(relatedCards(index, { ...origin, node, selection: "PostgreSQL" }), []);
const mixed = await buildIndex([doc("zh", "为什么TCP需要重传", "TCP如何重传")], "mine");
assert.equal(relatedCards(mixed, origin).length, 1);
const shared = await buildIndex([{ ...doc("repo", "模块 B", "其他内容"), nodes: [{ id: "root", base_url: "https://github.com/org/repo/blob/main/b.js" }] }], "mine");
assert.equal(relatedCards(shared, { holeId: "mine", node: { id: "root", base_url: "https://github.com/org/repo/blob/main/a.js" } })[0].reason, "相同来源");
const reverse = await buildIndex([{ ...sender, nodes: [node] }], "sixth");
assert.ok(relatedCards(reverse, { holeId: "sixth", node: { id: "root" } })[0].incoming);
const many = await buildIndex(Array.from({ length: 500 }, (_, i) => doc(String(i), `TCP ${i}`, i === 415 ? "拥塞窗口" : "其他主题")), "mine");
assert.equal(relatedCards(many, origin)[0].entry.holeId, "415");

const loop = doc("loop", "事件循环", "事件循环（Event Loop）让任务协作。事件循环在 Linux 上使用 `epoll` 等待通知。");
const linux = doc("linux", "epoll 的就绪队列", "就绪队列的处理过程。");
const js = doc("js", "Node.js Event Loop", "Timers and callbacks.");
const concepts = await buildIndex([loop, linux, js, doc("noise", "Other", "epoll"), doc("other", "其他技术", "不同的知识")], "loop");
const query = { holeId: "loop", node: loop.nodes[0], selection: "事件循环" };
const matches = relatedCards(concepts, query);
assert.deepEqual(matches.map(hit => hit.entry.holeId), ["js", "linux"]);
assert.match(matches[0].reason, /别名/);
assert.match(matches[1].reason, /概念线索 · epoll/);
assert.ok(matches.every(hit => !hit.link));
assert.deepEqual(relatedCards(concepts, { ...query, selection: "其他无关词汇" }), []);
const ambiguous = await buildIndex([doc("one", "第一篇", "甲乙丙（ABC）"), doc("two", "第二篇", "另一含义（ABC）")], "");
assert.equal(ambiguous.aliases.has("abc"), false);
{
  const memo = new WeakMap();
  const one = doc("one", "第一篇", "甲乙丙（ABC）"), two = doc("two", "第二篇", "另一含义（ABC）");
  const cached = (docs, current) => buildIndex(docs, current, undefined, memo);
  const both = await cached([one, two, control], "one");
  assert.equal(both.aliases.has("abc"), false);
  const next = await cached([one, control], control.hole_id);
  assert.equal(next.aliases.get("abc"), "甲乙丙", "deleting a conflicting definition restores the alias");
  assert.deepEqual(next.records.map(r => r.holeId), ["one"]);
  const updated = await cached([doc("one", "新标题", "新术语"), control], "");
  assert.equal(updated.aliases.has("abc"), false);
  assert.equal(updated.records[0].title, "新标题");
  assert.equal(updated.records[1], both.records[1], "reuse unchanged evidence after switching documents");
}
assert.deepEqual(relationsOf(loop.nodes[0]), []);

const server = doc("server", "I/O", "Redis uses epoll to monitor sockets.\nNode.js 的 Event Loop 依赖 libuv。\n```txt\nRedis uses unrelated\n```");
const tech = await buildIndex([server, doc("poll", "epoll internals", "Kernel readiness notifications"),
  doc("uv", "libuv internals", "Worker pool"), doc("irrelevant", "unrelated code", "Example only"),
  doc("overlap", "epolling", "Unrelated substring"), doc("ordinary", "sockets guide", "Generic prose")], "server");
const connected = selection => relatedCards(tech, { holeId: "server", node: server.nodes[0], selection }).map(hit => hit.entry.holeId);
assert.deepEqual(connected("Redis"), ["poll"]);
assert.deepEqual(connected("Event Loop"), ["uv"]);
assert.deepEqual(connected("Event Looping"), []);
for (const context of ["Redis uses epoll, while Kafka uses ZooKeeper.", "Redis 使用 epoll，而 Kafka 依赖 ZooKeeper。", "Redis uses epoll and Kafka uses ZooKeeper."]) {
  for (const indexed of [true, false]) {
    const source = doc("deps", "依赖", indexed ? context : "");
    const index = await buildIndex([source, doc("io", "epoll internals", "I/O"), doc("queue", "Kafka", "Messages"), doc("zk", "ZooKeeper internals", "Coordination")], "deps");
    const hits = relatedCards(index, { holeId: "deps", node: source.nodes[0], selection: "Redis", context: indexed ? "" : context });
    assert.deepEqual(hits.map(hit => hit.entry.holeId), ["io"], context);
  }
}

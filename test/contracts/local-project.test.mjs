/** @protects Bounded local repository scans, fresh reads on follow-up, cancellation and private file exclusion. */
import assert from "node:assert/strict";
import { scanFolder, scanRevision } from "../../src/web/github/local-scan.js";
import { projectQuery } from "../../src/web/github/project-query.js";
import { numberedSources } from "../../src/web/github/study.js";
import { buildAnswerMessages } from "../../src/core/prompts/answering-v1.js";

const visited = [], opened = [];
let modified = 1;
function folder(tree, prefix = "") {
  return {
    async *values() {
      visited.push(prefix);
      for (const [name, value] of Object.entries(tree)) yield { name, kind: typeof value === "string" ? "file" : "directory" };
    },
    async getDirectoryHandle(name) {
      assert.ok(![".git", "node_modules", "dist", "build", "vendor", ".."].includes(name));
      if (!tree[name]) throw new DOMException("missing", "NotFoundError");
      return folder(tree[name], prefix + name + "/");
    },
    async getFileHandle(name) {
      if (!Object.hasOwn(tree, name)) throw new DOMException("missing", "NotFoundError");
      const text = tree[name];
      return { getFile: async () => ({ size: text.length, lastModified: modified, text: async () => { opened.push(name); return text; } }) };
    },
  };
}
const tree = { ".git": {}, node_modules: {}, dist: {}, vendor: {}, "package.json": "{}", src: {
  "main.js": "export function main() { return 1; }", "credentials.js": "forbidden", "big.js": "X".repeat(524289),
  auth: { "login.js": "export function signIn() { return 'fresh-code'; }" },
} };
const root = folder(tree);
const first = await scanFolder({ root });
assert.deepEqual(visited, ["", "src/"]);
assert.deepEqual(first.sources.map(s => s.path), ["src/main.js", "package.json"]);
const follow = await scanFolder({ root, query: "登录是怎么实现的？", index: first.index });
assert.equal(follow.sources[0].path, "src/auth/login.js");
assert.doesNotMatch(JSON.stringify(follow.index), /fresh-code|node_modules|credentials/);
assert.ok(!opened.includes("big.js"));
modified++;
tree.src.auth["login.js"] = "export function signIn() { return 20; }";
const updated = await scanFolder({ root, query: "signIn", index: follow.index });
assert.match(updated.sources[0].lines[0], /return 20/);
tree.src.auth["login.js"] = "const token = 'DONT_SEND';";
assert.deepEqual((await scanFolder({ root, query: "login", index: updated.index })).sources, []);
delete tree.src.auth["login.js"];
tree.src.auth["login-new.js"] = "function signIn() {}";
const moved = await scanFolder({ root, query: "login", index: [...updated.index, { path: "../hidden.js" }] });
assert.deepEqual(moved.sources.map(s => s.path), ["src/auth/login-new.js"]);
assert.ok(!moved.index.some(row => row.path === "src/auth/login.js"));
const abort = new AbortController();
abort.abort();
await assert.rejects(scanFolder({ root, signal: abort.signal }), { name: "AbortError" });
let count = 0;
const huge = { ...root, async *values() {
  yield { kind: "file", name: "package.json" };
  for (; count < 100000; count++) yield { kind: "file", name: `image${count}.png` };
} };
assert.equal((await scanFolder({ root: huge })).sources.length, 1);
assert.ok(count <= 2500);

// The same implementation and caller must reach the model even when the
// natural-language explanation is missing or contradicts the implementation.
const jobs = { "queue.js": 'import { retryLater } from "./retry.js"; export function schedule() { return retryLater(3); }',
  "retry.js": "export function retryLater(seconds) { return setTimeout(run, seconds * 1000); }" };
const main = 'import { schedule } from "./jobs/queue.js"; schedule();';
const branch = { parent_id: "current", parent_markdown: "先执行 `schedule()`，再进入 `retryLater`。", related_branches: "unrelatedDatabase()" };
assert.equal(projectQuery({ ...branch, question: "什么是指数退避？" }), "");
assert.doesNotMatch(projectQuery({ ...branch, selected_text: "login", question: "它调用了谁？" }), /schedule|unrelatedDatabase/);
for (const readme of ["", "失败后怎么重试？三秒。", "失败后怎么重试？三十秒。"]) {
  const docs = readme ? { "README.md": readme } : {};
  const sample = folder({ ...docs, "package.json": "{}", src: { "main.js": main, jobs, auth: { "login.js": "function login() {}" } } });
  const guide = await scanFolder({ root: sample });
  assert.deepEqual(guide.sources.slice(0, 3).map(s => s.path), ["src/main.js", "src/jobs/queue.js", "src/jobs/retry.js"]);
  assert.deepEqual(guide.index.find(item => item.path === "src/main.js").imports, ["src/jobs/queue.js"]);
  const remote = new Map(Object.entries({ ...docs, "package.json": "{}", "src/main.js": main, "src/jobs/queue.js": jobs["queue.js"], "src/jobs/retry.js": jobs["retry.js"], "src/auth/login.js": "function login() {}" }));
  for (const question of ["失败后怎么重试？", "要等多久再试？", "它接下来调用了谁？", "retryLater"]) {
    const query = projectQuery({ ...branch, question });
    const local = await scanFolder({ root: sample, index: guide.index, query });
    let reads = 0;
    const github = await scanRevision({ paths: [...remote.keys()], cached: () => null,
      read: async name => { reads++; return remote.get(name).split("\n"); } }, query, ["src/main.js"], null);
    assert.ok(reads <= 4);
    for (const sources of [local.sources, github]) {
      assert.ok(sources.length <= 4);
      const messages = buildAnswerMessages({ question, projectSources: numberedSources(sources) });
      assert.match(messages[0].content, /Prefer the implementation/);
      assert.match(messages[1].content, /retryLater\(3\)/, question);
      assert.match(messages[1].content, /seconds \* 1000/, question);
      assert.doesNotMatch(messages[1].content, /unrelatedDatabase|login\.js/);
    }
  }
}
const unsafe = folder({ src: { "main.js": 'import "../../outside.js"; import "./.git/a.js"; import "./credentials.js"; import "../node_modules/a.js";' } });
assert.deepEqual((await scanFolder({ root: unsafe })).index.map(i => i.path), ["src/main.js"]);
assert.match(buildAnswerMessages({ question: "谁实现了它？", projectSources: [] })[0].content, /remain unverified/);

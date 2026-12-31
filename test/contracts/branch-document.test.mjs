/** @protects extracting a branch with or without descendants and referenced assets. */
import assert from "node:assert/strict";
import { branchDocument, saveBranch } from "../../src/web/branch-copy.js";
import { toPersistedHole, parsePersistedHole } from "../../src/core/schema.js";
import { buildHole } from "../support/knowledge-fixtures.mjs";

const source = buildHole({ title: "Original", markdown: "Context", branches: [
  { title: "Child", quote: "Context", markdown: "child ![image](asset:diagram.png)", children: [
    { title: "Note", note: true, quote: "child", markdown: "margin" },
    { title: "Detail", markdown: "nested" },
  ] }, { title: "Sibling", markdown: "![other](asset:other.png)" },
] });
source.nodes[1].extensions.github = { repo: "demo/project", snippets: [{ code: "let count = 0" }] };
source.nodes[2].extensions.note = { docked: true };
source.nodes[0].base_url = "https://example.org/";
const before = structuredClone(source);
const id = source.nodes[1].id;
const copy = branchDocument(source, id, "Independent", false);
const stored = parsePersistedHole(toPersistedHole(copy));
assert.deepEqual(stored.nodes.map(n => n.title), ["Independent", "Note"]);
assert.equal(stored.nodes[0].base_url, source.nodes[0].base_url);
assert.equal(stored.nodes[1].parent_id, stored.root_id);
assert.equal(stored.nodes[1].extensions.note.docked, true);
assert.equal(stored.nodes[0].extensions.github.snippets[0].code, "let count = 0");
assert.ok(stored.nodes.every(n => !source.nodes.some(s => s.id === n.id)));
assert.equal(stored.nodes[0].extensions.knowledge_links[0].nodeId, id);
assert.equal(branchDocument(source, id, "Whole", true).nodes.length, 3);
copy.nodes[0].extensions.github.snippets[0].code = "changed";
assert.deepEqual(source, before);
const operations = [];
const store = {
  getAsset: (holeId, name) => { assert.equal(holeId, source.hole_id); assert.equal(name, "diagram.png"); return new Blob(["image"]); },
  saveHole: hole => operations.push(hole.hole_id),
  putAssets: (holeId, assets) => { assert.equal(holeId, copy.hole_id); assert.equal(assets.length, 1); throw new Error("failed write"); },
  deleteHole: holeId => operations.push(`remove ${holeId}`),
};
await assert.rejects(saveBranch(store, source, copy, () => false), /closed/);
await assert.rejects(saveBranch(store, source, copy, () => true), /failed write/);
assert.deepEqual(operations, [copy.hole_id, `remove ${copy.hole_id}`]);

/** @protects A queued reading position cannot acknowledge a failed document write. */
import assert from "node:assert/strict";
import { HoleEngine } from "../../src/core/engine/hole-engine.js";
import { buildHole } from "../support/knowledge-fixtures.mjs";

for (const fail of [true, false]) {
  const hole = buildHole({ title: "Before", markdown: "Text" });
  const writes = [];
  let start = () => {}, release = () => {};
  const started = new Promise(resolve => { start = () => resolve(undefined); });
  const blocked = new Promise(resolve => { release = () => resolve(undefined); });
  const store = {
    async saveHole(snapshot) {
      writes.push(snapshot.title);
      if (writes.length === 1) {
        start();
        await blocked;
        if (fail) throw new Error("offline");
      }
    },
    async saveViewState() { writes.push("view"); },
  };
  const engine = new HoleEngine({ hole, port: { store, emit() {}, ids: { newId: () => "node" } } });
  engine.dispatch({ type: "hole_title", title: "Edited" });
  assert.equal(engine.hasUnsavedContent(), true);
  const first = engine.flushSave();
  await started;
  const scroll = () => {
    engine.dispatch({ type: "view_state", state: { node_id: hole.root_id } });
    return engine.flushSave();
  };
  const queued = scroll();
  assert.equal(engine.hasUnsavedContent(), true, "a queued view cannot hide an in-flight edit");
  release();
  if (fail) await assert.rejects(first, /offline/);
  else await first;
  await queued;
  assert.equal(engine.hasUnsavedContent(), false);
  assert.deepEqual(writes, ["Edited", fail ? "Edited" : "view"]);
  assert.equal(engine.saveChain.hasUnsaved(), false);
  const view = scroll();
  assert.equal(engine.hasUnsavedContent(), false, "a view alone never counts as content");
  await view;
  assert.deepEqual(writes, ["Edited", fail ? "Edited" : "view", "view"]);
}

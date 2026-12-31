/** @protects Server editors retry uncertain saves and preserve both writers' documents and assets. */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { buildHole } from "../support/knowledge-fixtures.mjs";
import { startServerHost, TEST_ADMIN_KEY } from "../support/server-host.mjs";
import { RemoteStore } from "../../src/web/store/remote-store.js";
import { localEditor } from "../../src/web/store/local-editor.js";
import { createSaveChain } from "../../src/core/hole-host.js";

const host = await startServerHost();
const session = { key: TEST_ADMIN_KEY, unlocked: true, authHeaders: () => ({ Authorization: `Bearer ${TEST_ADMIN_KEY}` }) };
const send = (path, init) => fetch(host.baseUrl + path, init);
const outside = new RemoteStore({ session, fetchImpl: send });

async function setup(intercept = send) {
  const seed = buildHole({ title: "Title", markdown: "Before", branches: [{ title: "Other", markdown: "Second" }] });
  seed.nodes[0].extensions.custom = { a: 1, b: 2 };
  await outside.saveHole(seed);
  const errors = [], copies = [];
  const store = new RemoteStore({ session, fetchImpl: intercept, onWriteError: error => errors.push(error) });
  const id = seed.hole_id;
  const tab = await store.loadHole(id);
  const editor = localEditor(store, tab, dest => copies.push(dest));
  async function change(index, text) {
    const hole = await outside.loadHole(id);
    hole.nodes[index].markdown = text;
    await outside.saveHole(hole);
  }
  async function save(text) {
    tab.nodes[0].markdown = text;
    await editor.saveHole(tab);
  }
  const read = (dest = id) => outside.loadHole(dest);
  return { id, tab, editor, store, errors, copies, change, save, read };
}

try {
  for (const scenario of ["later branch", "never arrived", "same field"]) {
    let first = true;
    const t = await setup(async (path, init) => {
      if (init.method !== "PUT" || !first) return send(path, init);
      first = false;
      if (scenario !== "never arrived") assert.ok((await send(path, init)).ok);
      throw new Error("Unconfirmed");
    });
    await assert.rejects(t.save("Typing"), { code: "network" });
    await t.change(scenario === "same field" ? 0 : 1, "Assistant");
    await t.save(scenario === "never arrived" ? "Before" : "More typing");
    if (scenario === "same field") {
      assert.equal((await t.read()).nodes[0].markdown, "Assistant");
      assert.equal((await t.read(t.copies[0])).nodes[0].markdown, "More typing");
    } else {
      assert.deepEqual(t.copies, []);
      assert.deepEqual((await t.read()).nodes.map(n => n.markdown), [scenario === "never arrived" ? "Before" : "More typing", "Assistant"]);
    }
  }
  {
    let lose = true, reads = 0;
    const t = await setup(async (path, init) => {
      const response = await send(path, init);
      if (!init.method) reads++;
      if (init.method === "PUT" && response.ok && lose) {
        lose = false;
        throw new Error("Lost reply");
      }
      return response;
    });
    await assert.rejects(t.save("First"), { code: "network" });
    assert.equal(reads, 1, "ordinary save needs no extra read");
    assert.equal((await t.read()).nodes[0].markdown, "First");
    await t.save("Second");
    assert.equal((await t.read()).nodes[0].markdown, "Second");
    assert.deepEqual(t.copies, []);
  }
  {
    const t = await setup();
    await t.change(1, "Assistant");
    await t.save("Tab");
    await t.save("Later");
    assert.deepEqual((await t.read()).nodes.map(n => n.markdown), ["Later", "Assistant"]);
    const revision = (await t.read()).updated_at;
    await t.editor.saveViewState(t.id, { node_id: t.tab.root_id });
    assert.equal((await t.read()).updated_at, revision);
    assert.deepEqual(t.errors, []);
    assert.deepEqual(t.copies, []);
  }
  {
    const t = await setup();
    const other = await t.read();
    other.nodes[0].extensions.custom = { b: 2, a: 1 };
    await outside.saveHole(other);
    t.tab.nodes[0].extensions.custom.a = 3;
    await t.save("Tab");
    assert.equal((await t.read()).nodes[0].extensions.custom.a, 3);
    assert.deepEqual(t.copies, []);
  }
  {
    let fail = true;
    const t = await setup(async (path, init) => {
      const response = await send(path, init);
      if (fail && init.method === "PUT" && path.endsWith("/assets/paste-two.png")) throw new Error("Lost asset reply");
      return response;
    });
    await outside.putAsset(t.id, "paste-one.png", new Blob(["pixels"]));
    await outside.putAsset(t.id, "paste-two.png", new Blob(["more"]));
    await t.change(0, "Assistant");
    const count = (await outside.listHoles()).length;
    await assert.rejects(t.save("Tab"), { code: "network" });
    assert.deepEqual(t.copies, []);
    assert.equal(t.editor.documentId, t.id);
    fail = false;
    await t.save("Continued");
    assert.equal((await outside.listHoles()).length, count + 1);
    assert.deepEqual(t.copies, [t.editor.documentId]);
    assert.equal((await t.read(t.editor.documentId)).nodes[0].markdown, "Continued");
    assert.equal(await (await t.editor.getAsset(t.id, "paste-one.png")).text(), "pixels");
    assert.equal(await (await t.editor.getAsset(t.id, "paste-two.png")).text(), "more");
    assert.equal((await t.read()).nodes[0].markdown, "Assistant");
  }
  {
    const flags = [];
    const t = await setup((path, init) => {
      if (init.method === "PUT") flags.push(init.keepalive);
      return send(path, init);
    });
    await t.save("visible");
    Object.defineProperty(globalThis, "document", { configurable: true, value: { visibilityState: "hidden" } });
    try {
      await t.save("hidden");
      await t.save("文".repeat(24000));
      assert.deepEqual(flags, [false, true, false]);
    } finally {
      delete globalThis.document;
    }
  }
  {
    const t = await setup();
    await outside.deleteHole(t.id);
    await t.editor.saveHole(t.tab);
    assert.deepEqual(t.copies, []);
    await t.save("Recovered");
    assert.equal(await t.read(), null);
    assert.equal((await t.read(t.editor.documentId)).nodes[0].markdown, "Recovered");
  }
  {
    let puts = 0;
    const t = await setup(async (path, init) => {
      if (init.method === "PUT") await t.change(1, String(++puts));
      return send(path, init);
    });
    await assert.rejects(t.save("Tab"), { status: 409 });
    assert.equal(puts, 3);
    assert.deepEqual(t.errors.map(e => e.status), [409]);
  }
  {
    const t = await setup();
    const values = new Map();
    Object.defineProperty(globalThis, "localStorage", { configurable: true,
      value: { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) } });
    for (const modelSource of /** @type {const} */ (["site", "byok"])) {
      const visitor = new RemoteStore({ modelSource, session: { key: "", unlocked: false, authHeaders: () => ({}) },
        fetchImpl(path, init) { assert.equal(init.method, undefined); return send(path, init); } });
      const local = await visitor.loadHole(t.id);
      local.title = modelSource;
      await visitor.saveHole(local);
      assert.equal((await visitor.loadHole(t.id)).title, modelSource);
      assert.equal((await t.read()).title, "Title");
    }
    delete globalThis.localStorage;
  }
  {
    let fail = true;
    const chain = createSaveChain({ debounceMs: 100, save: () => async () => { if (fail) throw new Error("offline"); } });
    assert.equal(chain.hasUnsaved(), false);
    chain.schedule();
    assert.equal(chain.hasUnsaved(), true);
    const saving = chain.flush();
    assert.equal(chain.hasUnsaved(), true);
    await assert.rejects(saving, /offline/);
    assert.equal(chain.hasUnsaved(), true);
    fail = false;
    await chain.flush();
    assert.equal(chain.hasUnsaved(), false);
  }
} finally {
  await host.close();
  await fs.rm(host.dataDir, { recursive: true, force: true });
}

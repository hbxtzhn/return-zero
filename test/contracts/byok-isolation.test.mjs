/** @protects Visitor BYOK isolation, administrator server ownership, source switching and credential cleanup. */
import assert from "node:assert/strict";
import { createServerModel } from "../../src/web/server-model.js";
import { RemoteStore, clearByokCopies } from "../../src/web/store/remote-store.js";
import { clearAllApiKeys, getApiKey, saveApiKey } from "../../src/web/settings/credential-store.js";
import { loadSettings, patchSettings, saveSettings, resetSettingsCache } from "../../src/web/settings/settings.js";
import { buildHole } from "../support/knowledge-fixtures.mjs";

// Minimal localStorage polyfill for Node contract execution.
const backing = new Map();
globalThis.localStorage = /** @type {any} */ ({
  get length() { return backing.size; },
  key(index) { return [...backing.keys()][index] ?? null; },
  getItem(k) { return backing.has(k) ? backing.get(k) : null; },
  setItem(k, v) { backing.set(k, String(v)); },
  removeItem(k) { backing.delete(k); },
  clear() { backing.clear(); },
});

for (const preset of ["local", "subscriptions"]) {
  localStorage.setItem("rh-web-settings", JSON.stringify({preset, base_url: "http://localhost:41414/v1", token: "fixture", model: "old", generation_setup: {preset}}));
  resetSettingsCache();
  const current = loadSettings();
  assert.equal(current.preset, "openrouter");
  assert.equal(current.base_url, "https://openrouter.ai/api/v1");
  assert.equal(current.token, undefined);
  assert.equal(current.generation_setup, undefined);
}
localStorage.removeItem("rh-web-settings");
resetSettingsCache();

const seeded = buildHole({ title: "Shared doc", markdown: "Original server content." });
seeded.updated_at = "2026-12-19T00:00:00.000Z";

/** @type {Array<{ method: string, path: string }>} */
const requests = [];
const mockFetch = async (input, init = {}) => {
  const method = (init.method || "GET").toUpperCase();
  const path = String(input);
  requests.push({ method, path });
  if (method === "GET" && path === `/api/holes/${seeded.hole_id}`) {
    return new Response(JSON.stringify(seeded), { status: 200, headers: { "Content-Type": "application/json" } });
  }
  throw new Error(`Unexpected remote request in BYOK mode: ${method} ${path}`);
};

const unlockedSession = {
  key: "admin-key-should-not-write",
  unlocked: true,
  authHeaders: () => ({ Authorization: "Bearer admin-key-should-not-write" }),
};

const lockedSession = { key: "", unlocked: false, authHeaders: () => ({}) };
const store = new RemoteStore({
  session: lockedSession,
  modelSource: "byok",
  fetchImpl: mockFetch,
});

const loaded = await store.loadHole(seeded.hole_id);
assert.ok(loaded);
assert.equal(loaded.title, "Shared doc");

// Mutate with a BYOK-generated answer and save.
loaded.nodes[0].markdown += "\n\nLocal BYOK follow-up answer.";
await store.saveHole(loaded);
await store.putAsset(seeded.hole_id, "paste-local.png", new Uint8Array([1, 2, 3]));
await store.deleteAsset(seeded.hole_id, "paste-local.png");
await assert.rejects(store.deleteHole(seeded.hole_id), { status: 401 });

const writeRequests = requests.filter((r) => r.method !== "GET" && r.method !== "HEAD");
assert.deepEqual(writeRequests, [], "BYOK mode must send zero PUT/POST/DELETE requests to server");

// Simulate page refresh with a brand new RemoteStore instance.
const afterRefresh = new RemoteStore({
  session: lockedSession,
  modelSource: "byok",
  fetchImpl: mockFetch,
});
const restored = await afterRefresh.loadHole(seeded.hole_id);
assert.ok(restored?.nodes[0].markdown.includes("Local BYOK follow-up answer."), "BYOK local copy must survive refresh");

// Clearing local BYOK copies restores the shared server document.
const adminStore = new RemoteStore({ session: unlockedSession, modelSource: "byok", fetchImpl: mockFetch });
assert.ok(adminStore.canWrite());
assert.equal((await adminStore.loadHole(seeded.hole_id)).nodes[0].markdown, seeded.nodes[0].markdown);
await adminStore.saveHole(restored);
assert.ok(requests.every(request => request.method === "GET"), "old private answers cannot be published by unlocking");
clearByokCopies();
const afterClearCopy = new RemoteStore({
  session: lockedSession,
  modelSource: "byok",
  fetchImpl: mockFetch,
});
const serverAgain = await afterClearCopy.loadHole(seeded.hole_id);
assert.ok(!serverAgain?.nodes[0].markdown.includes("Local BYOK follow-up answer."));

// Credential storage and one-click clear.
saveApiKey({ preset: "custom_endpoint", api_key: "sk-byok-local-test", session_only: false });
assert.equal(getApiKey({ preset: "custom_endpoint", session_only: false }), "sk-byok-local-test");
clearAllApiKeys();
assert.equal(getApiKey({ preset: "custom_endpoint", session_only: false }), "");
assert.equal(getApiKey({ preset: "custom_endpoint", session_only: true }), "");

const failures = [];
if ((await store.loadHole(seeded.hole_id)).nodes[0].markdown.includes("Local BYOK")) failures.push("same-store copy survived clear");
for (const session_only of [true, false]) {
  saveSettings({ preset: "openrouter", session_only, api_key: "fixture" });
  clearAllApiKeys();
  patchSettings({ output_language: "en" });
  if (getApiKey(loadSettings()) || "api_key" in loadSettings()) failures.push(`key restored after patch (session only ${session_only})`);
}
const priorSession = { ...lockedSession };
const oldEditor = new RemoteStore({ session: priorSession, modelSource: "byok", fetchImpl: mockFetch });
const oldHole = await oldEditor.loadHole(seeded.hole_id);
priorSession.unlocked = true;
try { await oldEditor.saveHole(oldHole); } catch { failures.push("old browser editor attempted server write"); }
assert.deepEqual(failures, []);
assert.equal(oldEditor.visitorCopies.size, 0);
assert.equal(oldEditor.owner, "byok-local");
const key = `rh-byok-copy:${seeded.hole_id}`;
const late = Promise.resolve().then(() => oldEditor.saveHole(oldHole));
clearByokCopies();
await late;
assert.ok(!backing.has(key), "a delayed save cannot undo erasure");
const visitorSession = { ...unlockedSession, unlocked: false };
const visitor = new RemoteStore({ session: visitorSession, fetchImpl: mockFetch });
const visitorDoc = await visitor.loadHole(seeded.hole_id);
visitorSession.unlocked = true;
await visitor.saveHole(visitorDoc);
assert.equal(visitor.owner, "visitor-memory");
assert.equal(visitor.visitorCopies.size, 1);
visitor.retire();
assert.equal(visitor.visitorCopies.size, 0);
const shared = new RemoteStore({ session: unlockedSession, fetchImpl: mockFetch });
await shared.saveHole(oldHole);
await shared.saveHole(visitorDoc);
assert.ok(requests.every(request => request.method === "GET"));

// The host contract runs without the model pane. Flush failure must leave the
// source and the active document alone, and queued navigation cannot slip in.
globalThis.document = /** @type {any} */ ({ documentElement: { lang: "en" }, querySelector: () => null });
globalThis.HTMLInputElement = /** @type {any} */ (class {});
globalThis.fetch = mockFetch;
patchSettings({ model_source: "byok", token: "fixture", providers: { subscriptions: { token: "fixture" } } });
const events = [];
let fail = true;
/** @type {RemoteStore} */
let editor;
const abort = new AbortController();
const active = {
  id: seeded.hole_id, view: { mode: "canvas", node_id: seeded.root_id, draft: "private" },
  host: { abortByNode: new Map([["request", abort]]), flushSave() { events.push("flush"); if (fail) throw new Error("quota"); } },
};
const model = createServerModel({
  session: unlockedSession, current: () => active, publish: next => { editor = next; },
  mount(hole, options, commit) {
    assert.equal(options.keepSettings, true);
    assert.deepEqual(hole.view_state, { mode: "canvas", node_id: seeded.root_id });
    assert.ok(abort.signal.aborted);
    assert.ok(commit());
    events.push("mount");
  }, refresh() {}, showToast() {}, home() {}, onSearch() {}, capture: false,
});
const original = editor;
assert.equal(original.owner, "server");
assert.equal(original.modelSource, "byok");
const sources = [];
const unsubscribe = model.subscribeSource(() => sources.push(model.actions.getModelSource()));
const blocked = await model.actions.setModelSource("site");
assert.deepEqual(sources, []);
assert.equal(blocked.ok, false);
assert.equal(blocked.source, "byok");
assert.equal(loadSettings().model_source, "byok");
assert.equal(editor, original);
assert.equal(abort.signal.aborted, false);
fail = false;
const switched = model.actions.setModelSource("site");
const navigation = model.run(() => events.push("navigation"));
assert.deepEqual(await switched, { ok: true, source: "site" });
await navigation;
assert.deepEqual(events.slice(-2), ["mount", "navigation"]);
assert.equal(editor.owner, "server");
assert.deepEqual(sources, ["site"]);
unsubscribe();
await original.saveHole(structuredClone(oldHole));
assert.ok(!backing.has(key));
assert.deepEqual(await model.actions.clearCredentials(), { ok: true, source: "site" });
patchSettings({ output_language: "zh" });
assert.ok(!loadSettings().token && !loadSettings().providers.subscriptions);
assert.equal(unlockedSession.unlocked, true);
assert.ok(requests.every(request => request.method === "GET"));
console.log("BYOK isolation contract passed");

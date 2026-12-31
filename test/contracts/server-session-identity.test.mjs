/** @protects server identity epochs against late status responses and retired store 401s. */
import assert from "node:assert/strict";
import { createServerSession } from "../../src/web/server-host.js";
import { RemoteStore } from "../../src/web/store/remote-store.js";

const pending = [];
const fetchImpl = (url, init) => new Promise(resolve => pending.push({ url, init, resolve }));
const session = createServerSession({ fetchImpl });
const first = session.refresh();
assert.equal(pending.length, 1);
session.lock();
pending.shift().resolve(new Response(JSON.stringify({ unlocked: true, model: "late", llm_ready: true }), { status: 200 }));
await first;
assert.equal(session.unlocked, false, "late anonymous status cannot restore the old admin");
const unlockFetch = session.unlock("admin-fixture");
assert.equal(pending.length, 1);
pending.shift().resolve(new Response(null, { status: 204 }));
await new Promise(resolve => queueMicrotask(resolve));
const refreshFetch = pending.shift();
assert.ok(refreshFetch);
session.lock();
refreshFetch.resolve(new Response(JSON.stringify({ unlocked: true, model: "stale", llm_ready: true }), { status: 200 }));
await unlockFetch;
assert.equal(session.unlocked, false, "lock during unlock refresh wins over stale status");

const revoked = session.unlock("fixture");
session.lock();
pending.shift().resolve(new Response(null, { status: 204 }));
assert.equal((await revoked).ok, false);
assert.equal(pending.length, 0);
const anonymous = session.refresh();
const oldStatus = pending.shift();
const again = session.unlock("fixture");
pending.shift().resolve(new Response(null, { status: 204 }));
await Promise.resolve();
pending.shift().resolve(Response.json({ unlocked: true }));
assert.ok((await again).ok);
oldStatus.resolve(Response.json({ unlocked: false }));
await anonymous;
assert.equal(session.unlocked, true);

let unauthorized = 0;
const store = new RemoteStore({ session: { get key() { return "admin-fixture"; }, get unlocked() { return true; }, authHeaders: () => ({}) }, modelSource: "byok",
  fetchImpl: async () => new Response(JSON.stringify({ error: { message: "stale" } }), { status: 401 }), onUnauthorized: () => unauthorized++ });
store.retire();
await assert.rejects(() => store.request("/api/late"));
assert.equal(unauthorized, 0, "retired store cannot revoke the current session");
console.log("server session identity contract passed");

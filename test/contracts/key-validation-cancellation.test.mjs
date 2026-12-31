/** @protects delayed key validation cancellation and no secret serialization. */
import assert from "node:assert/strict";
import { validateKeyForPreset } from "../../src/web/settings/key-validation.js";

/** @type {(value: Response) => void} */
let resolveFetch = () => {};
globalThis.fetch = async () => new Promise(resolve => { resolveFetch = resolve; });
const controller = new AbortController();
const status = /** @type {any} */ ({ textContent: "", className: "" });
const pending = validateKeyForPreset({ key: "sk-or-v1-fixture-key-that-is-long-enough", presetId: "openrouter", statusEl: status, signal: controller.signal });
controller.abort();
status.textContent = "Cleared";
resolveFetch(new Response(JSON.stringify({ data: { label: "fixture" } }), { status: 200 }));
assert.equal(await pending, false);
assert.equal(status.textContent, "Cleared");
console.log("key validation cancellation contract passed");

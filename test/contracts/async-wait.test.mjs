/** @protects asynchronous browser predicates from passing on a truthy Promise. */
import assert from "node:assert/strict";
import { waitForAsync } from "../support/wait-for-async.mjs";

const page = { evaluate: (fn, arg) => fn(arg) };
await assert.rejects(waitForAsync(page, async () => false, undefined, { timeout: 100 }), /last value: false/);
let attempts = 0;
await waitForAsync(page, async (target) => ++attempts === target, 2);
assert.equal(attempts, 2);

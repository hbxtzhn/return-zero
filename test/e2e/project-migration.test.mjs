/** @protects Browser-only folder links migrate atomically without overwriting newer grants. */
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { serveStatic } from "../support/static-server.mjs";

const server = await serveStatic("src");
const browser = await chromium.launch();
try {
  const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
  for (const mode of ["existing", "failure", "fresh"]) {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${port}/web/github/local-project.js`);
    const result = await page.evaluate(async scenario => {
      const old = "sidelearn-projects", current = "return-zero-projects";
      const names = async () => (await indexedDB.databases()).map(db => db.name);
      const seed = (name, entries) => new Promise((resolve, reject) => {
        const open = indexedDB.open(name, 1);
        open.onupgradeneeded = () => {
          const folders = open.result.createObjectStore("folders");
          for (const [id, version] of entries) folders.put({ root: { name: id }, index: [id], version }, id);
        };
        open.onerror = () => reject(open.error);
        open.onsuccess = () => { open.result.close(); resolve(undefined); };
      });
      if (scenario !== "fresh") {
        await seed(old, [["a", "linked"], ["b", "obsolete"]]);
        await seed(current, [["b", "newer"]]);
      }
      const open = indexedDB.open.bind(indexedDB);
      let legacyOpens = 0;
      indexedDB.open = (name, version) => {
        if (name === old) legacyOpens++;
        return open(name, version);
      };
      const original = IDBObjectStore.prototype.add;
      if (scenario === "failure") {
        IDBObjectStore.prototype.add = function (...args) {
          const request = original.apply(this, args);
          request.addEventListener("success", () => this.transaction.abort());
          return request;
        };
      }
      const project = await import(location.pathname);
      const a = await project.readProject("a");
      IDBObjectStore.prototype.add = original;
      const b = await project.readProject("b");
      const remaining = await names();
      if (scenario === "failure") {
        const retry = await import(location.pathname + "?retry");
        if ((await retry.readProject("a"))?.version !== "linked") throw new Error("failed migration cannot be retried");
      }
      if (scenario === "existing") {
        await project.forgetProject("a");
        const reopened = await import(location.pathname + "?again");
        if (await reopened.readProject("a")) throw new Error("disconnected folder resurrected");
      }
      return { a, b: b?.version, remaining: remaining.sort(), legacyOpens };
    }, mode);
    if (mode === "fresh") assert.equal(result.legacyOpens, 0);
    else assert.equal(result.b, "newer");
    if (mode === "existing") assert.deepEqual(result.a, { root: { name: "a" }, index: ["a"], version: "linked" });
    else assert.equal(result.a, undefined);
    assert.deepEqual(result.remaining, mode === "failure" ? ["return-zero-projects", "sidelearn-projects"] : ["return-zero-projects"]);
    await page.close();
  }
} finally {
  await browser.close();
  server.close();
}

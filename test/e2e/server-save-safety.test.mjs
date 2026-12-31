/** @protects Unlocked editor save races, hidden-page flush, conflict notice and failed navigation recovery. */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { chromium } from "playwright";
import { buildHole } from "../support/knowledge-fixtures.mjs";
import { startMockUpstream, startServerHost, TEST_ADMIN_KEY } from "../support/server-host.mjs";
import { waitForAsync } from "../support/wait-for-async.mjs";

const upstream = await startMockUpstream({ chunkDelayMs: 60 });
const host = await startServerHost({ env: { LLM_BASE_URL: upstream.baseUrl } });
const browser = await chromium.launch();
const errors = [];
const doc = title => buildHole({ title, markdown: "Before" });
const first = doc("Alpha"), second = doc("Beta");
const streaming = doc("Streaming"), retry = doc("Retry");
const illustrated = buildHole({ title: "Illustrated", markdown: "Before\n\n![Sample](asset:sample.png)" });
const url = id => `${host.baseUrl}/api/holes/${id}`;
const page = await browser.newPage({ locale: "en-US", viewport: { width: 1280, height: 820 } });
page.setDefaultTimeout(8000);
page.on("pageerror", error => errors.push(error.message));
const toast = page.locator("#web-toast.visible");
const root = ".card.root .doc-content";
const dirty = () => page.evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
const clean = () => page.waitForFunction(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
const stored = id => host.storage.loadHole(id);
async function outside(id, fields) {
  const hole = await stored(id);
  if (fields.markdown) hole.nodes[0].markdown = fields.markdown;
  if (fields.title) hole.title = fields.title;
  const response = await fetch(url(id), { method: "PUT", body: JSON.stringify(hole),
    headers: { Authorization: `Bearer ${TEST_ADMIN_KEY}`, "Content-Type": "application/json", "X-Rabbithole-Base-Revision": hole.updated_at } });
  assert.ok(response.ok);
}
async function type(text) {
  await page.click(".card.root .card-more");
  await page.click("#cm-edit-body");
  await page.fill(".body-editor", text);
}
async function submit() {
  await page.press(".body-editor", "Control+Enter");
  await page.locator(".body-editor").waitFor({ state: "detached" });
}
const switchTo = async id => {
  const button = page.locator(`.rail-row[data-hole="${id}"] .rail-open`);
  if (!await page.evaluate(() => document.body.classList.contains("rail-open"))) await page.click("#t-rail");
  await button.click();
};
try {
  for (const hole of [first, second, illustrated, streaming, retry]) await host.storage.saveHole(hole);
  const png = await page.evaluate(() => document.createElement("canvas").toDataURL().split(",")[1]);
  await host.storage.putAsset(illustrated.hole_id, "sample.png", Buffer.from(png, "base64"));
  const id = first.hole_id;
  await page.clock.install();
  await page.addInitScript(key => localStorage.setItem("rh-admin-key", key), TEST_ADMIN_KEY);
  await page.goto(host.baseUrl + "/" + streaming.hole_id, { waitUntil: "networkidle" });
  await page.locator("body.rh-admin .card.root").waitFor();
  await clean();
  await streamingSwitch(streaming.hole_id, false);
  await switchTo(retry.hole_id);
  await page.waitForURL(host.baseUrl + "/" + retry.hole_id);
  await streamingSwitch(retry.hole_id, true);
  await switchTo(id);
  await page.waitForURL(host.baseUrl + "/" + id);
  await page.locator(root, { hasText: "Before" }).waitFor();
  await type("From tab");
  assert.equal(await dirty(), true, "the unsubmitted textarea is a draft");
  await outside(id, { markdown: "From assistant" });
  await submit();
  const notice = "This document changed elsewhere. Your edits are saved in a conflict copy.";
  await toast.filter({ hasText: notice }).waitFor();
  await clean();
  const copy = (await host.storage.listHoles()).find(hole => hole.title === "Alpha (conflict copy)");
  assert.ok(copy);
  assert.equal((await stored(id)).nodes[0].markdown, "From assistant");
  assert.equal((await stored(copy.hole_id)).nodes[0].markdown, "From tab");
  await page.mouse.move(0, 0);
  await page.clock.fastForward(16000);
  assert.match(await toast.innerText(), /conflict copy/);
  for (const [width, height] of [[1280, 820], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await toast.locator("[data-notice-dismiss]").waitFor();
    const box = await toast.boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= width);
    await page.screenshot({ path: `test-artifacts/server-save-safety/conflict-${width}.png`, animations: "disabled" });
  }
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.route(url(copy.hole_id), route => route.request().method() === "PUT" ? route.abort() : route.continue());
  await type("More typing");
  await submit();
  await toast.filter({ hasText: "Couldn't save" }).waitFor();
  assert.equal(await dirty(), true);
  await page.unroute(url(copy.hole_id));
  await page.mouse.move(0, 0);
  await page.clock.fastForward(5000);
  await toast.filter({ hasText: notice }).waitFor();
  await toast.getByRole("button", { name: "Open copy" }).click();
  await page.waitForURL(host.baseUrl + "/" + copy.hole_id);
  assert.equal(await page.title(), copy.title);
  await page.locator(root, { hasText: "More typing" }).waitFor();
  await clean();
  assert.equal((await stored(copy.hole_id)).nodes[0].markdown, "More typing");
  assert.equal(await page.locator(".rail-row.current .rail-title").textContent(), copy.title);
  assert.equal(await toast.count(), 0);

  // A title change must not conflict with a debounced font edit. Hide in the
  // same task and stop timers so neither debounce can rescue a missing flush.
  await switchTo(second.hole_id);
  await page.waitForURL(host.baseUrl + "/" + second.hole_id);
  await page.locator(root).waitFor();
  await clean();
  await outside(second.hole_id, { title: "Elsewhere" });
  await page.click(".card.root .card-more");
  await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now() + 1000)));
  await page.evaluate(() => {
    document.getElementById("cm-textup").click();
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
    Reflect.deleteProperty(document, "visibilityState");
  });
  await waitForAsync(page, async path => (await (await fetch(path)).json()).nodes[0].font_scale === 1.1, url(second.hole_id));
  await page.clock.resume();
  await page.keyboard.press("Escape");
  await clean();
  assert.equal((await stored(second.hole_id)).title, "Elsewhere");
  assert.equal(await toast.count(), 0);

  let release = () => {}, started = () => {};
  const blocked = new Promise(resolve => { release = () => resolve(undefined); });
  const saving = new Promise(resolve => { started = () => resolve(undefined); });
  await page.route(url(second.hole_id), async route => {
    if (route.request().method() !== "PUT") return route.continue();
    started();
    await blocked;
    return route.abort();
  });
  await type("Keep this");
  await submit();
  assert.equal(await dirty(), true);
  await saving;
  assert.equal(await dirty(), true);
  release();
  await toast.filter({ hasText: "Couldn't save" }).waitFor();
  assert.equal(await dirty(), true, "failed content still prompts");
  const failed = page.waitForEvent("requestfailed", request => request.url() === url(second.hole_id) && request.method() === "PUT");
  await switchTo(id);
  await failed;
  assert.ok(page.url().endsWith(second.hole_id));
  assert.match(await page.innerText(root), /Keep this/);
  await page.unroute(url(second.hole_id));
  await type("Keep this too");
  await submit();
  await switchTo(id);
  await page.waitForURL(host.baseUrl + "/" + id);
  const merged = await stored(second.hole_id);
  assert.equal(merged.title, "Elsewhere");
  assert.equal(merged.nodes[0].font_scale, 1.1);
  assert.equal(merged.nodes[0].markdown, "Keep this too");
  await page.locator(root, { hasText: "From assistant" }).waitFor();
  await clean();
  await type("Conflict to dismiss");
  await outside(id, { markdown: "Another change" });
  await submit();
  await toast.filter({ hasText: notice }).waitFor();
  await toast.getByRole("button", { name: "Close" }).click();
  assert.equal(await toast.count(), 0);
  await page.clock.fastForward(16000);
  assert.equal(await toast.count(), 0);
  await switchTo(second.hole_id);
  await page.locator(root, { hasText: "Keep this too" }).waitFor();
  await type("Conflict to leave");
  await outside(second.hole_id, { markdown: "One last change" });
  await submit();
  await toast.filter({ hasText: notice }).waitFor();
  await switchTo(id);
  await page.locator(root, { hasText: "Another change" }).waitFor();
  assert.equal(await toast.count(), 0);

  await switchTo(illustrated.hole_id);
  const img = page.locator(root + " img");
  await img.evaluate(el => el.decode());
  await type("Tab\n\n![Sample](asset:sample.png)");
  await outside(illustrated.hole_id, { markdown: "Different\n\n![Sample](asset:sample.png)" });
  await submit();
  await toast.filter({ hasText: notice }).waitFor();
  await img.evaluate(el => el.decode());
  await toast.getByRole("button", { name: "Open copy" }).click();
  const copied = (await host.storage.listHoles()).find(hole => hole.title === "Illustrated (conflict copy)");
  await page.waitForURL(host.baseUrl + "/" + copied.hole_id);
  assert.ok((await img.getAttribute("src")).includes(`/api/holes/${copied.hole_id}/assets/`));
  await host.storage.deleteHole(illustrated.hole_id);
  await type("After deletion\n\n![Sample](asset:sample.png)");
  await submit();
  await img.evaluate(el => el.decode());
  await clean();
  await page.reload();
  await page.locator(root, { hasText: "After deletion" }).waitFor();
  await img.evaluate(el => el.decode());
  await clean();
  const viewUrl = url(copied.hole_id) + "/view";
  let failView = () => {};
  const pendingView = new Promise(resolve => { failView = () => resolve(undefined); });
  await page.route(viewUrl, async route => {
    await pendingView;
    await route.abort();
  });
  const viewStarted = page.waitForRequest(viewUrl);
  const box = await page.locator("#viewport").boundingBox();
  await page.mouse.move(box.x + 60, box.y + box.height - 60);
  await page.mouse.down();
  await page.mouse.move(box.x + 160, box.y + box.height - 120, { steps: 8 });
  await page.mouse.up();
  const pendingPrompt = await dirty();
  await viewStarted;
  const savingPrompt = await dirty();
  failView();
  await toast.filter({ hasText: "Couldn't save" }).waitFor();
  const failedPrompt = await dirty();
  assert.deepEqual([pendingPrompt, savingPrompt, failedPrompt], [false, false, false], "view-only saves never prompt");
  await switchTo(id);
  await page.locator(root, { hasText: "Another change" }).waitFor();
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await host.close();
  await upstream.close();
  await fs.rm(host.dataDir, { recursive: true, force: true });
}

async function streamingSwitch(id, failFinal) {
  upstream.streams.push(["# Long answer\n\n", ...Array.from({ length: 80 }, (_, i) => "word" + i + " ")]);
  await page.locator(".card.root .nc-handle").evaluate(button => /** @type {HTMLElement} */ (button).click());
  await page.fill(".card.root .card-composer textarea", "Explain this");
  await page.keyboard.press("Enter");
  const answer = page.locator(".card:not(.root) .doc-content").first();
  await answer.filter({ hasText: "word" }).waitFor();
  let puts = 0;
  let putsAtLoad = -1;
  const destination = url(second.hole_id);
  await page.route(destination, route => {
    if (route.request().method() === "GET") putsAtLoad = puts;
    return route.continue();
  });
  await page.route(url(id), async route => {
    if (route.request().method() !== "PUT") return route.continue();
    const count = ++puts;
    if (count === 1) {
      const previous = await answer.textContent();
      await page.locator(".card.root .card-more").evaluate(el => /** @type {HTMLElement} */ (el).click());
      await page.click("#cm-textup");
      await page.waitForFunction(text =>
        document.querySelector(".card:not(.root) .doc-content")?.textContent !== text, previous);
    }
    if (failFinal && count === 2) return route.abort();
    await route.continue();
  });
  await switchTo(second.hole_id);
  if (failFinal) {
    await toast.filter({ hasText: "Couldn't save" }).waitFor();
    assert.ok(page.url().endsWith(id));
    assert.equal(await dirty(), true);
    assert.equal(puts, 2);
    await page.unroute(url(id));
    await switchTo(second.hole_id);
  }
  await page.waitForURL(host.baseUrl + "/" + second.hole_id);
  await page.locator(root, { hasText: "Before" }).waitFor();
  if (!failFinal) assert.equal(putsAtLoad, 1, "start loading the destination after one drain, before the final save");
  assert.equal(puts, 2, "one navigation save and one final save, not one per streaming chunk");
  assert.equal((await stored(id)).nodes[0].font_scale, 1.1, "teardown flush includes the edit during PUT");
  await page.unroute(destination);
  await page.unroute(url(id));
}

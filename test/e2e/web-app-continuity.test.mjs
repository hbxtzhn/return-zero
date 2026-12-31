/** @protects concurrent local editing, unfinished work and the order of browser history visits. */
import assert from "node:assert/strict";
import { bootWebApp } from "../support/web-app-harness.mjs";
import { buildHole, importHoles } from "../support/knowledge-fixtures.mjs";
import { routeProvider, seedConfiguredOpenRouter } from "../support/provider-mock.mjs";
import { startServerHost } from "../support/server-host.mjs";
import { selectVisibleText } from "../support/visible-selection.mjs";

const app = await bootWebApp();
const context = await app.browser.newContext({ locale: "en-US", viewport: { width: 1280, height: 820 } });
context.setDefaultTimeout(7000);
const errors = [];
context.on("page", p => p.on("pageerror", e => errors.push(e.message)));
async function storedWhen(predicate) {
  const deadline = Date.now() + 7000;
  do {
    const hole = await page.evaluate(() => window.__rabbitholeTest.readStoredHole());
    if (predicate(hole.nodes[0])) return hole;
    await new Promise(resolve => setTimeout(resolve, 40));
  } while (Date.now() < deadline);
  assert.fail("Timed out waiting for the committed document");
}
const page = await context.newPage();
const doc = title => buildHole({ title, markdown: `# ${title}\n\nreference text\n\n` + "A paragraph for scrolling.\n\n".repeat(90) });
const root = ".card.root .doc-content";
async function edit(tab, text, save = true) {
  await tab.click(".card.root .card-more");
  await tab.click("#cm-edit-body");
  const editor = tab.locator(".card.root .body-editor");
  await editor.fill(`# Alpha\n\n${text}\n\nreference text`);
  if (save) {
    await editor.press("Control+Enter");
    await editor.waitFor({ state: "detached" });
    await storedWhen(node => node.markdown.includes(text));
  }
}
async function zoomOut() {
  await page.evaluate(() => window.__rabbitholeTest.waitForCanvasViewSettled());
  const notch = () => page.locator("#viewport").dispatchEvent("wheel", { ctrlKey: true, deltaY: 100, clientX: 90, clientY: 410 });
  for (let i = 0; i < 32 && (await page.textContent("#zoom-label")) !== "15%"; i++) await notch();
  await page.waitForTimeout(220); // release the first gesture before leaving the canvas
  await notch();
}
async function scrollTo(top) {
  // A real scroll starts with input that releases the restoration hold.
  await page.keyboard.press("Shift");
  await page.locator(".card.root .card-body").evaluate((el, y) => { el.scrollTop = y; }, top);
  await at(top);
}
async function at(top) {
  await page.waitForFunction(y => Math.abs((document.querySelector(".card.root .card-body")?.scrollTop ?? -100) - y) < 2, top);
}
try {
  await seedConfiguredOpenRouter(page);
  let calls = 0;
  let started = () => {};
  const requested = new Promise(resolve => { started = () => resolve(undefined); });
  await routeProvider(page, { streams: [["discarded"], ["# Complete\n\nRetry succeeded."]], providerDelayMs: 1800,
    onProviderCall: () => { calls++; started(); } });
  await page.goto(app.baseUrl, { waitUntil: "networkidle" });
  await importHoles(page, [doc("Alpha")]);
  const alpha = page.url();
  const popup = context.waitForEvent("page");
  await page.click("#t-project", { modifiers: ["Control"] });
  const other = await popup;
  await other.click(".graph-plate");
  await other.waitForSelector(root);
  await edit(page, "Important new content");
  const handle = await other.locator(".card.root .card-resize").boundingBox();
  const x = handle.x + handle.width / 2, y = handle.y + handle.height / 2;
  await other.keyboard.down("Alt");
  await other.mouse.move(x, y);
  await other.mouse.down();
  await other.mouse.move(x + 90, y + 65, { steps: 4 });
  await other.mouse.up();
  await other.keyboard.up("Alt");
  const stored = await storedWhen(node => node.font_scale > 1);
  assert.match(stored.nodes[0].markdown, /Important new content/);
  await edit(other, "Concurrent revision", false);
  await other.locator(".body-editor").press("Control+Enter");
  await other.locator("#web-toast", { hasText: /conflict/i }).waitFor();
  await edit(other, "Concurrent revision, continued", false);
  await other.locator(".body-editor").press("Control+Enter");
  assert.match((await page.evaluate(() => window.__rabbitholeTest.readStoredHole())).nodes[0].markdown, /Important new content/);
  await other.click("#t-project");
  await other.locator(".graph-plate-group", { hasText: /conflict/i }).click();
  await other.locator(root, { hasText: "Concurrent revision, continued" }).waitFor();
  await other.close();
  await edit(page, "Draft still here", false);
  await zoomOut();
  await page.locator("#web-toast", { hasText: /finish editing/i }).waitFor();
  await page.click("#t-zout");
  assert.equal(page.url(), alpha);
  assert.match(await page.locator(".body-editor").inputValue(), /Draft still here/);
  await page.locator(".body-editor").press("Escape");
  await page.click("#zoom-label");
  await page.reload({ waitUntil: "networkidle" });
  await selectVisibleText(page, { rootSelector: root, text: "reference text" });
  await page.fill("#ask-text", "Explain this");
  await page.press("#ask-text", "Control+Enter");
  await page.locator(".card:not(.root) .loading").waitFor();
  await requested;
  await zoomOut();
  await page.locator(`.graph-plate-group[data-hole="${new URL(alpha).pathname.slice(1)}"]`).click();
  const retry = page.locator(".card:not(.root) .provider-retry");
  await retry.waitFor();
  assert.equal(calls, 1);
  await retry.click();
  await page.locator(".card:not(.root) .doc-content", { hasText: "Retry succeeded" }).waitFor();
  assert.equal(calls, 2);
  await importHoles(page, [doc("Beta")]);
  const beta = page.url();
  await scrollTo(720);
  await importHoles(page, [doc("Gamma")]);
  await page.goBack();
  await page.waitForURL(beta);
  await at(720);
  await scrollTo(1300);
  await page.goBack();
  await page.waitForURL(alpha);
  await page.locator(root, { hasText: "Important new content" }).waitFor();
  await page.goForward();
  await page.waitForURL(beta);
  await at(1300);
  const unfinished = buildHole({ title: "Interrupted", markdown: "# Interrupted", branches: [
    { title: "Partial", markdown: "Already received", question: "What happens next?" },
  ] });
  unfinished.nodes[1].status = "pending";
  await importHoles(page, [unfinished]);
  await page.reload({ waitUntil: "networkidle" });
  await retry.waitFor();
  assert.match(await page.locator(".card:not(.root) .doc-content").innerText(), /Already received/);
  assert.equal(calls, 2, "reloading a partial answer must not spend another request");
  await checkDelayedNavigation();
  assert.deepEqual(errors, []);
} finally { await app.close(); }

async function checkDelayedNavigation() {
  const host = await startServerHost();
  const tab = await context.newPage();
  const docs = ["First", "Second", "Third"].map(doc);
  let release = () => {};
  const gate = new Promise(resolve => { release = () => resolve(undefined); });
  try {
    for (const hole of docs) await host.storage.saveHole(hole);
    await tab.goto(`${host.baseUrl}/${docs[0].hole_id}`, { waitUntil: "networkidle" });
    await tab.click("#t-rail");
    for (const hole of docs.slice(1)) {
      await tab.click(`.rail-row[data-hole="${hole.hole_id}"] .rail-open`);
      await tab.locator(root, { hasText: hole.title }).waitFor();
    }
    const url = `${host.baseUrl}/api/holes/${docs[1].hole_id}`;
    await tab.route(url, async route => { await gate; await route.continue().catch(() => {}); });
    const pending = tab.waitForRequest(url);
    await tab.goBack();
    const request = await pending;
    await tab.goBack();
    await tab.locator(root, { hasText: "First" }).waitFor();
    release();
    await (await request.response())?.finished();
    await tab.waitForFunction(() => window.__rabbitholeTest.currentHoleId() === location.pathname.slice(1));
    await tab.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(new URL(tab.url()).pathname, `/${docs[0].hole_id}`);
    assert.match(await tab.locator(".card.root .card-title").innerText(), /First/);
    assert.match(await tab.locator(root).innerText(), /reference text/);
  } finally { release(); await tab.close(); await host.close(); }
}

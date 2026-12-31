/** @protects the self-hosted site in the browser: the visitor's read-only view (no writes, no edit surfaces), unlocking with the admin key, creating through the server's model proxy, tag suggestions (admin only, counted, skipped at the cap), relocking, phone viewing with a toolbar that fits, and the /add phone capture page. */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { chromium, devices } from "playwright";
import { buildHole, sampleLibrary } from "../support/knowledge-fixtures.mjs";
import { TEST_ADMIN_KEY, TEST_LLM_KEY, startMockUpstream, startServerHost } from "../support/server-host.mjs";
import { ROOT, assertActionRow } from "../support/web-app-harness.mjs";

const SHOTS = process.env.RABBITHOLE_SHOTS_DIR || path.join(ROOT, "test-artifacts", "server-mode");
await fs.mkdir(SHOTS, { recursive: true });

const upstream = await startMockUpstream({ chunkDelayMs: 10 });
// A local article site for /add; reaching it needs the test-only override.
const articleSite = http.createServer((_req, res) => {
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(`<!doctype html><html><head><title>Phone article</title><meta property="og:title" content="Saved from a phone"></head><body><article><h1>Saved from a phone</h1>${"<p>A WeChat-length paragraph about reading later on the desktop, long enough to count as an article for the extractor.</p>".repeat(4)}</article></body></html>`);
});
await new Promise((resolve) => articleSite.listen(0, "127.0.0.1", () => resolve(undefined)));
const ARTICLE_URL = `http://127.0.0.1:${/** @type {import("node:net").AddressInfo} */ (articleSite.address()).port}/s/phone-article`;
const host = await startServerHost({ env: { LLM_BASE_URL: upstream.baseUrl, FETCH_ALLOW_PRIVATE_ADDRESSES: "1" } });
for (const hole of sampleLibrary()) await host.storage.saveHole(hole);
const browser = await chromium.launch({ args: ["--lang=en-US"] });
/** The document verifyUnlockCreateRelock leaves with one suggestion still pending. */
let suggestedHoleId = "";
try {
  await verifyVisitorView();
  await verifyVisitorSendsNoWrites();
  await verifyUnlockCreateRelock();
  await verifyDarkSurfaces();
  await verifyPhone();
  await verifyPhoneCapture();
  await verifyPhoneCaptureChinese();
  await verifyImportAtCap();
  await verifyFirstOpen();
  console.log("server mode verification passed");
} finally {
  await browser.close();
  await host.close();
  await upstream.close();
  await new Promise((resolve) => articleSite.close(() => resolve(undefined)));
}

/** The phone toolbar: zoom buttons hidden (pinch replaces them), nothing to scroll. @param {import("playwright").Page} page @param {string} where */
async function assertToolbarFits(page, where) {
  const bar = await page.locator("#taskbar").evaluate((element) => ({
    scrollWidth: element.scrollWidth,
    clientWidth: element.clientWidth,
    right: element.getBoundingClientRect().right,
    zoom: getComputedStyle(/** @type {Element} */ (element.querySelector(".zoom-controls"))).display,
  }));
  assert.equal(bar.zoom, "none", `${where}: the zoom buttons are hidden on phones`);
  assert.ok(bar.scrollWidth <= bar.clientWidth, `${where}: the toolbar fits without scrolling (${JSON.stringify(bar)})`);
  assert.ok(bar.right <= 390, `${where}: the toolbar stays on screen`);
}

/** @param {{ colorScheme?: "light" | "dark", device?: any }} [options] */
async function freshPage({ colorScheme = "light", device = null } = {}) {
  const context = await browser.newContext(device ? { ...device, colorScheme } : { viewport: { width: 1280, height: 820 }, colorScheme });
  const page = await context.newPage();
  /** @type {string[]} */
  const writes = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    // Unlocking is a key check, not a write.
    if (url.pathname.startsWith("/api/") && url.pathname !== "/api/unlock" && !["GET", "HEAD"].includes(request.method())) writes.push(`${request.method()} ${url.pathname}`);
  });
  /** @type {string[]} */
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  return { context, page, writes, errors };
}

/** @param {import("playwright").Page} page */
async function openFirstDocument(page) {
  await page.waitForSelector("#graph .graph-plate");
  await page.locator('#graph .graph-plate-group[aria-label="Open QUIC 连接建立"]').click();
  await page.waitForSelector(".card.root .doc-content[data-node-id]");
}

async function verifyFirstOpen() {
  const hole = buildHole({ title: "Formula", markdown: "A triangle.\n\n$$x^2+y^2=z^2$$" });
  await host.storage.saveHole(hole);
  const { context, page } = await freshPage();
  try {
    /** @type {string[]} */
    const requests = [];
    page.on("request", request => requests.push(request.url()));
    await page.coverage.startJSCoverage();
    await page.goto(host.baseUrl + "/" + hole.hole_id);
    await page.waitForSelector(".card.root .katex");
    const card = page.locator(".card.root");
    const height = await card.evaluate(element => element.getBoundingClientRect().height);
    const fonts = await page.evaluate(async () => {
      await document.fonts.ready;
      return Array.from(document.fonts).filter(face => face.family.includes("KaTeX_") && face.status === "loaded").length;
    });
    assert.equal(fonts, 20);
    assert.equal(await card.evaluate(element => element.getBoundingClientRect().height), height);
    const scripts = await page.coverage.stopJSCoverage();
    const hints = await page.locator('link[rel="modulepreload"], link[rel="preload"]').evaluateAll(
      links => links.map(link => /** @type {HTMLLinkElement} */ (link)).map(link => ({ url: link.href, rel: link.rel }))
    );
    assert.ok(hints.some(hint => hint.url.includes("canvas-runtime-")));
    const version = await page.locator('link[rel="stylesheet"][href*="styles.css"]').evaluate(
      link => new URL(/** @type {HTMLLinkElement} */ (link).href).search
    );
    assert.match(version, /^\?v=[a-f0-9]{12}$/);
    const entries = requests.map(url => new URL(url)).filter(url => /^\/[^/]+\.(?:m?js|css|svg)$/.test(url.pathname));
    for (const entry of entries) assert.equal(entry.search, version, entry.pathname);
    assert.equal(new Set(entries.map(entry => entry.pathname)).size, entries.length);
    for (const { url, rel } of hints) {
      assert.deepEqual(requests.filter(request => new URL(request).pathname === new URL(url).pathname), [url]);
      if (rel === "modulepreload") {
        const script = scripts.find(entry => entry.url === url);
        assert.ok(script?.functions.some(fn => fn.ranges.some(range => range.count > 0)), "unused preload: " + url);
      }
    }
  } finally {
    await context.close();
  }
}

async function verifyVisitorView() {
  const { context, page, writes, errors } = await freshPage();
  try {
    await page.goto(host.baseUrl, { waitUntil: "networkidle" });
    await page.waitForSelector("#graph .graph-plate");
    assert.equal(await page.locator("#graph .graph-plate").count(), 6, "visitors see the whole library on the graph");
    assert.ok(await page.evaluate(() => document.body.classList.contains("rh-visitor")), "no key: the visitor view");
    assert.equal(await page.locator("#t-new").isVisible(), false, "no New Rabbithole for visitors");
    assert.equal(await page.locator("#t-lock").isVisible(), true, "the lock button is offered");
    assert.equal(await page.getAttribute("#t-lock", "aria-label"), "Unlock editing");
    const lockIsLast = await page.evaluate(() => {
      const lock = document.getElementById("t-lock");
      return !!lock && lock.parentElement?.lastElementChild === lock && lock.previousElementSibling?.id === "t-settings";
    });
    assert.ok(lockIsLast, "the lock button is the last item of the top-right group");
    await page.screenshot({ path: path.join(SHOTS, "server-visitor-home.png") });

    // ⌘K searches the whole library at home.
    await page.keyboard.press("Control+k");
    await page.locator("#palette:not([hidden])").waitFor();
    await page.fill("#pal-text", "幂等");
    assert.ok(await page.locator("#pal-ask").isHidden(), "visitors can search without model access");
    await page.locator("#pal-results .pal-item:not([hidden])").first().waitFor();
    await page.keyboard.press("Escape");

    await openFirstDocument(page);
    await page.waitForTimeout(300);
    assert.ok(await page.evaluate(() => document.body.classList.contains("view-only")), "the canvas opens view-only");
    assert.equal(await page.locator(".card-composer").first().isVisible(), false, "no ask box on cards");
    // Selecting text offers no ask.
    await page.locator(".card.root .doc-content p").first().selectText();
    await page.mouse.up();
    await page.waitForTimeout(200);
    assert.equal(await page.locator("#ask.visible").count(), 0, "a selection does not open the ask surface");
    await page.locator(".card.root .card-more").click();
    await page.locator("#cardmenu.visible").waitFor();
    for (const id of ["cm-rename", "cm-edit-body", "cm-tags", "cm-convert", "cm-delete", "cm-extract"]) {
      assert.equal(await page.locator(`#${id}`).isVisible(), false, `${id} is hidden for visitors`);
    }
    assert.equal(await page.locator("#cm-link").isVisible(), true, "copying a card link stays");
    assert.equal(await page.locator("#cm-copy").isVisible(), true);
    await page.screenshot({ path: path.join(SHOTS, "server-visitor-document.png") });
    await page.keyboard.press("Escape");

    // Settings: Language and Appearance, a Server section, and dual-track Model section.
    await page.click("#t-settings");
    await page.locator("#settings-sheet").waitFor();
    assert.equal(await page.locator("#settings-nav-model").count(), 1, "model section offers site default and browser BYOK in server mode");
    assert.equal(await page.locator("#settings-nav-language").count(), 0);
    assert.equal(await page.locator("#settings-theme-row + #settings-language-row button").count(), 2);
    assert.equal(await page.locator("#settings-nav-appearance").count(), 1, "Appearance stays");
    await page.click("#settings-nav-server");
    assert.equal(await page.locator("[data-server-usage]").count(), 0);
    await page.locator("[data-settings-unlock]").click();
    await page.locator("#unlock-key").waitFor();
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("#unlock-modal").count(), 0);
    await page.keyboard.press("Escape");
    assert.deepEqual(writes, [], "a visitor sent no writes");
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

async function verifyVisitorSendsNoWrites() {
  const { context, page, writes } = await freshPage();
  try {
    await page.goto(host.baseUrl, { waitUntil: "networkidle" });
    await openFirstDocument(page);
    await page.waitForTimeout(500);
    // Pan the canvas, zoom, tidy, fold a card, and leave: everything a reader
    // does that the canvas would normally persist.
    const viewport = page.locator("#viewport");
    const box = await viewport.boundingBox();
    assert.ok(box);
    await page.mouse.move(box.x + 60, box.y + box.height - 60);
    await page.mouse.down();
    await page.mouse.move(box.x + 260, box.y + box.height - 160, { steps: 8 });
    await page.mouse.up();
    await page.mouse.wheel(0, 300);
    await page.click("#t-zin");
    await page.keyboard.press("t");
    await page.waitForTimeout(1200);
    await page.click("#t-project");
    await page.waitForSelector("#graph .graph-plate");
    await page.waitForTimeout(600);
    assert.deepEqual(writes, [], `panning, zooming and tidying as a visitor sends no write: ${writes.join(", ")}`);
    // The reader's place is kept on this device.
    const keptView = await page.evaluate(() => Object.keys(localStorage).some((key) => key.startsWith("rh-visitor-view:")));
    assert.ok(keptView, "the visitor's view stays in this browser");
  } finally {
    await context.close();
  }
}

async function verifyUnlockCreateRelock() {
  const { context, page, errors } = await freshPage();
  try {
    await page.goto(host.baseUrl, { waitUntil: "networkidle" });
    await page.waitForSelector("#graph .graph-plate");
    await page.click("#t-lock");
    await page.locator("#unlock-modal:not([hidden])").waitFor();
    await page.waitForFunction(() => document.activeElement?.id === "unlock-key");
    await assertActionRow(page.locator("#unlock-card .unlock-foot button"), 2, 34, { equalWidth: true });
    await page.keyboard.type("definitely-not-the-key");
    await page.keyboard.press("Enter");
    await page.locator("#unlock-status.error").waitFor();
    assert.equal((await page.locator("#unlock-status").innerText()).trim(), "That key is not valid.");
    await page.screenshot({ path: path.join(SHOTS, "server-unlock-dialog-light.png") });
    await page.fill("#unlock-key", TEST_ADMIN_KEY);
    await page.click("#unlock-submit");
    await page.locator("#unlock-modal").waitFor({ state: "detached" });
    await page.waitForFunction(() => document.body.classList.contains("rh-admin"));
    assert.equal(await page.evaluate(() => localStorage.getItem("rh-admin-key")), TEST_ADMIN_KEY, "the key is kept for this browser");
    assert.equal(await page.getAttribute("#t-lock", "aria-label"), "Lock editing");
    assert.equal(await page.locator("#t-new").isVisible(), true, "New Rabbithole appears once unlocked");

    const before = upstream.calls.length;
    const usedBefore = (await (await fetch(`${host.baseUrl}/api/status`, { headers: { Authorization: `Bearer ${TEST_ADMIN_KEY}` } })).json()).usage.used;
    upstream.streams.push(["# Server answer\n\n", "Explained through the server's model proxy."]);
    await page.click("#t-new");
    await page.locator("#composer-modal:not([hidden])").waitFor();
    await page.fill("#composer-input", "Why does the server hold the model key?");
    await page.keyboard.press("Enter");
    await page.waitForSelector(".card.root .doc-content:has-text(\"Explained through the server's model proxy.\")", { timeout: 20000 });
    assert.equal(upstream.calls.length, before + 1, "one model call went through the proxy");
    const seen = upstream.calls.at(-1);
    assert.equal(seen?.headers.authorization, `Bearer ${TEST_LLM_KEY}`, "the upstream saw the server's key");
    assert.ok(!JSON.stringify(seen?.headers).includes(TEST_ADMIN_KEY), "never the admin key");
    const holeId = new URL(page.url()).pathname.slice(1);
    assert.ok(holeId, "the new document has an address");
    assert.equal(await page.evaluate(() => document.body.classList.contains("view-only")), false, "the admin's canvas is editable");
    assert.equal((await (await fetch(`${host.baseUrl}/api/status`, { headers: { Authorization: `Bearer ${TEST_ADMIN_KEY}` } })).json()).usage.used, usedBefore + 1, "only the explicit request is billed");
    await page.waitForTimeout(800);
    await page.screenshot({ path: path.join(SHOTS, "server-admin-document.png") });
    await page.locator(".card.root .card-more").click();
    await page.click("#cm-tags");
    await page.fill("#tag-input", "密码学");
    await page.press("#tag-input", "Enter");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(800);
    assert.deepEqual((await host.storage.loadHole(holeId)).nodes[0].extensions.tags, ["密码学"]);
    suggestedHoleId = holeId;
    await page.locator(".card.root .card-more").click();
    await page.click("#cm-related");
    await page.locator(".related-panel input[type=search]").fill("Raft");
    await page.locator('[data-action="choose"]').first().click();
    await page.getByRole("button", { name: "Alternative" }).click();
    await page.getByText("Link created · Alternative").waitFor();
    assert.equal((await host.storage.loadHole(holeId)).nodes[0].extensions.knowledge_links[0].type, "对比方案");
    await page.keyboard.press("Escape");

    // Lose all three revision races, not just one mergeable title change.
    const elsewhere = await host.storage.loadHole(holeId);
    assert.ok(elsewhere);
    const holeRoute = `**/api/holes/${holeId}`;
    let races = 0;
    await page.route(holeRoute, async route => {
      if (route.request().method() === "PUT") {
        races++;
        await host.storage.saveHole({ ...elsewhere, title: "Changed on another device" });
      }
      await route.continue();
    });
    await page.locator(".card.root .card-more").click();
    await page.locator("#cardmenu.visible").waitFor();
    await page.click("#cm-textup");
    await page.keyboard.press("Escape");
    await page.locator("#web-toast", { hasText: "This document changed elsewhere. Reload to get the latest." }).waitFor({ timeout: 5000 });
    assert.equal(races, 3);
    await page.unroute(holeRoute);
    assert.equal((await host.storage.loadHole(holeId))?.title, "Changed on another device", "the newer copy was not overwritten");
    await page.screenshot({ path: path.join(SHOTS, "server-conflict-toast.png") });
    await page.click(".card.root .card-more");
    assert.equal(await page.innerText("#cm-textreset"), "110%");
    await page.keyboard.press("Escape");
    const saved = page.waitForResponse(response => response.url().endsWith(`/api/holes/${holeId}`) && response.request().method() === "PUT" && response.ok());
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await saved;
    const retried = await host.storage.loadHole(holeId);
    assert.equal(retried.title, "Changed on another device");
    assert.equal(retried.nodes[0].font_scale, 1.1);
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForSelector(".card.root .doc-content[data-node-id]");

    await page.click("#t-settings");
    await page.click("#settings-nav-server");
    await page.locator("[data-server-usage]").waitFor();
    await page.waitForFunction(() => document.querySelector("[data-server-lock]")?.textContent?.trim() === "Unlocked");
    await page.waitForFunction(() => /^[1-9]\d* \/ 200$/.test(document.querySelector("[data-server-usage]")?.textContent?.trim() || ""));
    assert.equal(await page.locator("[data-server-add]").count(), 0);
    await page.screenshot({ path: path.join(SHOTS, "server-settings-light.png") });
    await page.keyboard.press("Escape");

    // Relock: the same document, now read-only.
    await page.click("#t-lock");
    await page.waitForFunction(() => document.body.classList.contains("rh-visitor") && document.body.classList.contains("view-only"));
    assert.equal(await page.evaluate(() => localStorage.getItem("rh-admin-key")), null, "locking forgets the key");
    await page.waitForFunction(() => document.body.classList.contains("rh-visitor") && document.querySelector(".card.root .doc-content")?.textContent.includes("Explained through the server's model proxy."));
    await page.reload({ waitUntil: "networkidle" });
    await page.locator(".card.root .doc-content", { hasText: "Explained through the server's model proxy." }).waitFor();
    assert.ok(await page.evaluate(() => document.body.classList.contains("rh-visitor")), "after a reload: a visitor");
    assert.equal(await page.locator(".tag-suggest-row").count(), 0, "a visitor never sees tag suggestions");
    await page.locator(".card.root .card-more").click();
    await page.click("#cm-related");
    await page.getByText("Linked · Alternative").waitFor();
    assert.equal(await page.locator('.related-panel [data-action="choose"], .related-panel [data-action="remove"]').count(), 0);
    await page.keyboard.press("Escape");
    const stored = await host.storage.loadHole(holeId);
    assert.ok(stored, "the document lives on the server");

    // A stored key that stops working drops to the visitor view quietly.
    await page.evaluate(() => localStorage.setItem("rh-admin-key", "an-old-rotated-key-value"));
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForSelector(".card.root .doc-content[data-node-id]");
    assert.ok(await page.evaluate(() => document.body.classList.contains("rh-visitor")), "an invalid stored key reads as a visitor");
    assert.equal(await page.evaluate(() => localStorage.getItem("rh-admin-key")), null, "and is dropped");
    assert.equal(await page.locator(".web-toast.visible, #web-toast.visible").count(), 0, "without an error toast");
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

async function verifyDarkSurfaces() {
  const { context, page } = await freshPage({ colorScheme: "dark" });
  try {
    await context.addInitScript((key) => localStorage.setItem("rh-admin-key", key), TEST_ADMIN_KEY);
    await page.goto(host.baseUrl, { waitUntil: "networkidle" });
    await page.waitForFunction(() => document.body.classList.contains("rh-admin"));
    await page.click("#t-settings");
    await page.click("#settings-nav-server");
    await page.locator("[data-server-usage]").waitFor();
    await page.screenshot({ path: path.join(SHOTS, "server-settings-dark.png") });
    await page.keyboard.press("Escape");
    await page.click("#t-lock");
    await page.waitForFunction(() => document.body.classList.contains("rh-visitor"));
    await page.click("#t-lock");
    await page.locator("#unlock-modal:not([hidden])").waitFor();
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(SHOTS, "server-unlock-dialog-dark.png") });
    await page.fill("#unlock-key", TEST_ADMIN_KEY);
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.body.classList.contains("rh-admin"));
    await page.goto(`${host.baseUrl}/${suggestedHoleId}`, { waitUntil: "networkidle" });
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SHOTS, "server-document-dark.png") });
  } finally {
    await context.close();
  }
}

/** At the daily cap the suggestion call is skipped, and creating still works. Runs last: it adds a document. */
async function verifyPhoneCaptureChinese() {
  const context = await browser.newContext({ ...devices["iPhone 13"], locale: "zh-CN", colorScheme: "light" });
  const page = await context.newPage();
  try {
    await page.goto(`${host.baseUrl}/add`, { waitUntil: "networkidle" });
    await page.locator("#capture-key").waitFor();
    const viewport = await page.evaluate(() => ({
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      devicePixelRatio: window.devicePixelRatio,
      lang: document.documentElement.lang,
      documentWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth,
    }));
    assert.ok(viewport.innerWidth >= 320 && viewport.innerWidth <= 390, `Chinese /add uses a phone viewport (${JSON.stringify(viewport)})`);
    assert.equal(viewport.lang, "zh-CN", "the phone page uses explicit Simplified Chinese");
    assert.ok(viewport.documentWidth <= viewport.innerWidth, `the Chinese /add page has no document overflow (${JSON.stringify(viewport)})`);
    assert.ok(viewport.bodyWidth <= viewport.innerWidth, `the Chinese /add page has no body overflow (${JSON.stringify(viewport)})`);
    assert.equal(await page.locator(".capture-home").getAttribute("href"), "/", "the Chinese return link points home");
    assert.equal(await page.locator(".capture-home span").innerText(), "Return Zero", "the return link uses the product name");
    assert.equal(await page.locator("#capture-key").inputValue(), "", "the screenshot contains no entered key");
    await page.screenshot({ path: path.join(SHOTS, "server-add-locked-zh-iphone13.png"), scale: "css" });
    console.log(`Chinese /add screenshot viewport=${JSON.stringify(viewport)} path=${path.join(SHOTS, "server-add-locked-zh-iphone13.png")}`);
  } finally {
    await context.close();
  }
}

// A second server on the same data (one data directory per process) whose
// cap the calls made so far already exceed. Daily-limit tag suggestions must
// be skipped without surfacing an error.
async function verifyImportAtCap() {
  const capped = await startServerHost({ dataDir: host.dataDir, env: { LLM_BASE_URL: upstream.baseUrl, DAILY_LLM_LIMIT: "1" } });
  const { context, page, errors } = await freshPage();
  try {
    const usage = (await (await fetch(`${capped.baseUrl}/api/status`, { headers: { Authorization: `Bearer ${TEST_ADMIN_KEY}` } })).json()).usage;
    assert.ok(usage.used >= usage.limit, `the cap is reached (${JSON.stringify(usage)})`);
    const tagCallsBefore = upstream.calls.length;
    await context.addInitScript((key) => localStorage.setItem("rh-admin-key", key), TEST_ADMIN_KEY);
    await page.goto(capped.baseUrl, { waitUntil: "networkidle" });
    await page.waitForFunction(() => document.body.classList.contains("rh-admin"));
    await page.click("#t-new");
    await page.locator("#composer-modal:not([hidden])").waitFor();
    await page.fill("#composer-input", "# Pasted at the cap\n\nThis needs no model call to be created.\n\nA second paragraph.");
    await page.focus("#composer-input");
    await page.keyboard.press("Control+Enter");
    await page.locator(".card.root .doc-content", { hasText: "A second paragraph." }).waitFor();
    await page.waitForTimeout(1500);
    assert.equal(upstream.calls.length, tagCallsBefore, "no suggestion call once the cap is reached");
    assert.equal(await page.locator(".tag-suggest-row").count(), 0);
    assert.equal(await page.locator("#web-toast.visible").count(), 0, "and no error is shown for it");
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
    await capped.close();
  }
}

/** @param {import("playwright").CDPSession} client @param {Array<Array<{x: number, y: number}>>} frames */
async function touchPath(client, frames) {
  const points = (frame) => frame.map((point, id) => ({ x: point.x, y: point.y, id: id + 1, radiusX: 2, radiusY: 2, force: 1 }));
  await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: points(frames[0]) });
  for (const frame of frames.slice(1)) await client.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: points(frame) });
  await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

async function verifyPhone() {
  const { context, page, writes, errors } = await freshPage({ device: devices["iPhone 13"] });
  try {
    await page.goto(host.baseUrl, { waitUntil: "networkidle" });
    await page.waitForSelector("#graph .graph-plate");
    await page.waitForTimeout(300);
    await assertToolbarFits(page, "visitor graph");
    await page.screenshot({ path: path.join(SHOTS, "server-mobile-graph.png") });

    // Tap a document to open it, then go back to the graph.
    const plate = page.locator('#graph .graph-plate-group[aria-label="Open QUIC 连接建立"] .graph-plate');
    await plate.tap();
    await page.waitForSelector(".card.root .doc-content[data-node-id]");
    await page.waitForTimeout(500);
    assert.ok(await page.evaluate(() => document.body.classList.contains("view-only")));
    await assertToolbarFits(page, "visitor document");
    await page.screenshot({ path: path.join(SHOTS, "server-mobile-document.png") });
    await page.goBack();
    await page.waitForSelector("#graph .graph-plate");
    assert.equal(new URL(page.url()).pathname, "/", "back returns to the graph");

    const client = await context.newCDPSession(page);
    const transform = () => page.locator("#graph .graph-world").getAttribute("transform");
    // One finger pans the graph.
    const before = await transform();
    await touchPath(client, Array.from({ length: 8 }, (_, step) => [{ x: 200 - step * 12, y: 600 - step * 10 }]));
    await page.waitForTimeout(100);
    const panned = await transform();
    assert.notEqual(panned, before, "a one-finger drag pans the graph");
    // Two fingers pinch-zoom it.
    const scaleOf = (value) => Number(/scale\(([\d.]+)/.exec(value || "")?.[1] || NaN);
    await touchPath(client, Array.from({ length: 8 }, (_, step) => [{ x: 160 - step * 8, y: 420 }, { x: 230 + step * 8, y: 420 }]));
    await page.waitForTimeout(100);
    const pinched = await transform();
    assert.ok(scaleOf(pinched) > scaleOf(panned) * 1.1, `two fingers spread zooms in (${panned} → ${pinched})`);

    // Search without a keyboard: the toolbar entry opens the palette.
    assert.equal(await page.locator("#t-search").isVisible(), true, "phones get a search button");
    await page.locator("#t-search").tap();
    await page.locator("#palette:not([hidden])").waitFor();
    await page.fill("#pal-text", "Raft");
    await page.locator("#pal-results .pal-item:not([hidden])").first().waitFor();
    await page.screenshot({ path: path.join(SHOTS, "server-mobile-search.png") });
    await page.keyboard.press("Escape");
    await page.locator("#palette").waitFor({ state: "hidden" });

    // Unlock with the on-screen keyboard's Go key.
    await page.locator("#t-lock").tap();
    await page.locator("#unlock-modal:not([hidden])").waitFor();
    const field = page.locator("#unlock-key");
    const fieldBox = await field.boundingBox();
    assert.ok(fieldBox && fieldBox.y >= 0 && fieldBox.y + fieldBox.height <= 844 / 2, "the key field sits above where the on-screen keyboard rises");
    assert.equal(await field.getAttribute("enterkeyhint"), "go");
    await field.tap();
    await page.keyboard.type(TEST_ADMIN_KEY);
    await page.screenshot({ path: path.join(SHOTS, "server-mobile-unlock.png") });
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.body.classList.contains("rh-admin"));
    await page.waitForTimeout(200);
    await assertToolbarFits(page, "admin graph");
    await page.screenshot({ path: path.join(SHOTS, "server-mobile-toolbar-after.png") });
    assert.deepEqual(writes, [], "the phone visitor sent no writes");
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

async function verifyPhoneCapture() {
  for (const colorScheme of /** @type {const} */ (["light", "dark"])) {
    const { context, page, errors } = await freshPage({ device: devices["iPhone 13"], colorScheme });
    try {
      await page.goto(`${host.baseUrl}/add`, { waitUntil: "networkidle" });
      await page.locator("#capture-key").waitFor();
      assert.equal(await page.title(), "Save a link · Return Zero", "the capture page uses the server name");
      assert.equal(await page.locator(".capture-home span").innerText(), "Return Zero", "the return link uses the server name");
      assert.equal(await page.locator("#taskbar").count(), 0, "a page of its own, no canvas");
      await page.screenshot({ path: path.join(SHOTS, `server-add-locked-${colorScheme}.png`) });
      if (colorScheme === "dark") {
        await page.locator("#capture-key").fill(TEST_ADMIN_KEY);
        await page.keyboard.press("Enter");
        await page.locator("#capture-url").waitFor();
        const count = (await host.storage.listHoles()).length;
        await page.locator("#capture-url").fill("https://www.bilibili.com/video/BV1xx411c7mD");
        await page.locator("#capture-save").tap();
        await page.locator("#capture-status.error").waitFor();
        assert.match(await page.locator("#capture-status").innerText(), /Video links aren't supported yet/);
        assert.equal((await host.storage.listHoles()).length, count, "no placeholder is saved");
        await page.screenshot({ path: path.join(SHOTS, `server-add-unsupported-${colorScheme}.png`) });
        continue;
      }
      const field = page.locator("#capture-key");
      await field.tap();
      await page.keyboard.type("wrong-key-for-the-phone");
      await page.keyboard.press("Enter");
      await page.locator("#capture-status.error").waitFor();
      await field.fill(TEST_ADMIN_KEY);
      await page.locator("#capture-unlock").tap();
      await page.locator("#capture-url").waitFor();
      assert.equal(await page.getAttribute("#capture-url", "inputmode"), "url");
      assert.equal(await page.evaluate(() => localStorage.getItem("rh-admin-key")), TEST_ADMIN_KEY, "the key is kept for next time");

      const before = new Set((await host.storage.listHoles()).map((/** @type {any} */ hole) => hole.hole_id));
      const callsBeforeCapture = upstream.calls.length;
      await page.locator("#capture-url").fill(ARTICLE_URL);
      await page.locator("#capture-save").tap();
      await page.locator("#capture-open").waitFor({ timeout: 20000 });
      assert.equal((await page.locator("#capture-open").innerText()).trim(), "Saved from a phone");
      await page.screenshot({ path: path.join(SHOTS, `server-add-saved-${colorScheme}.png`) });
      const created = (await host.storage.listHoles()).filter((/** @type {any} */ hole) => !before.has(hole.hole_id));
      assert.equal(created.length, 1, "one document was saved");
      const hole = await host.storage.loadHole(created[0].hole_id);
      const root = hole.nodes.find((/** @type {any} */ node) => node.id === hole.root_id);
      assert.deepEqual(root.extensions?.tags, ["To learn"], "tagged to learn");
      assert.equal(upstream.calls.length, callsBeforeCapture);
      assert.equal(await page.getAttribute("#capture-open", "href"), `/${hole.hole_id}`);

      await page.locator("#capture-open").tap();
      await page.locator(".card.root").waitFor();

      // The library shows it, with its tag, on the graph.
      await page.locator("#t-project").tap();
      await page.waitForSelector("#graph .graph-plate");
      await page.locator('#graph .graph-plate-group[aria-label="Open Saved from a phone"]').waitFor();
      assert.ok(await page.locator("#graph").getByText("To learn").count() > 0, "the 待学习 tag appears on the graph");
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  }
}

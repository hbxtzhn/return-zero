/** @protects In-document model source changes, local answer and credential erasure, cross-tab access and locked visitors. */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";
import { buildHole } from "../support/knowledge-fixtures.mjs";
import { startServerHost, TEST_ADMIN_KEY } from "../support/server-host.mjs";

const host = await startServerHost();
const browser = await chromium.launch();
const shots = process.env.RABBITHOLE_SHOTS_DIR;
const doc = buildHole({ title: "Local answers", markdown: "Public reading material." });
const url = `${host.baseUrl}/${doc.hole_id}`;
const copyKey = `rh-byok-copy:${doc.hole_id}`;
const writes = [], errors = [];
const root = ".card.root .doc-content";
const radio = source => `[data-model-source="${source}"]`;

async function openSettings(page) {
  await page.click("#t-settings");
  await page.click("#settings-nav-model");
  await page.locator("#settings-sheet").waitFor();
}

async function sourceButtons(page) {
  const sizes = await page.locator("[data-model-source]").evaluateAll(async buttons => {
    await document.fonts.ready;
    return buttons.map(button => {
      const text = document.createRange();
      text.selectNodeContents(button);
      // Compare layout coordinates independently of the sheet's opening scale animation.
      return { width: button.offsetWidth, height: button.offsetHeight, x: button.offsetLeft, y: button.offsetTop, lines: text.getClientRects().length };
    });
  });
  assert.equal(sizes.length, 2);
  assert.equal(sizes[0].width, sizes[1].width);
  assert.equal(sizes[0].height, sizes[1].height);
  assert.ok(sizes.every(button => button.height >= 34 && button.lines === 1), "desktop source labels should fit on a single line");
  return sizes;
}

async function switchTo(page, source) {
  const sheet = await page.locator("#settings-sheet").elementHandle();
  await page.click(radio(source));
  await page.locator(`${radio(source)}[aria-checked=true]`).waitFor();
  assert.ok(await sheet.evaluate(node => node === document.querySelector("#settings-sheet")), "same sheet survives remount");
  assert.equal(page.url(), url);
}

async function readOnly(page, expected) {
  await page.waitForFunction(value => document.body.classList.contains("view-only") === value && !!document.querySelector(".card.root .doc-content"), expected);
  assert.equal(await page.locator(".card.root .card-composer").first().isVisible(), !expected);
}

try {
  await host.storage.saveHole(doc);
  if (shots) await fs.mkdir(shots, { recursive: true });
  for (const admin of [false, true]) {
    const context = await browser.newContext({ locale: "en-US", viewport: { width: 1280, height: 820 } });
    let flushingAdminView = false;
    await context.route("**/*", route => {
      const request = route.request();
      const address = new URL(request.url());
      if (address.origin !== host.baseUrl) return route.abort();
      if (address.pathname === "/api/unlock" && request.method() === "POST") return route.continue();
      if (address.pathname.startsWith("/api/") && !["GET", "HEAD"].includes(request.method())) {
        if (flushingAdminView && request.method() === "PUT" && address.pathname === `/api/holes/${doc.hole_id}/view`) {
          assert.deepEqual(Object.keys(request.postDataJSON()), ["view_state"]);
          return route.continue();
        }
        writes.push(`${request.method()} ${address.pathname}`);
        return route.abort();
      }
      if (address.pathname.startsWith("/fixture/")) return route.fulfill({ json: { data: [{ id: "fixture" }] } });
      return route.continue();
    });
    context.on("page", page => page.on("pageerror", error => errors.push(error.name)));
    await context.addInitScript(({ admin, key }) => {
      if (location.protocol !== "http:" || localStorage.getItem("rh-web-settings")) return;
      if (admin) localStorage.setItem("rh-admin-key", key);
      localStorage.setItem("rh-web-settings", JSON.stringify({ output_language: "en", preset: "custom_endpoint",
        model: "fixture", base_url: `${location.origin}/fixture/v1`, model_source: "site" }));
    }, { admin, key: TEST_ADMIN_KEY });
    const page = await context.newPage();
    await page.goto(url);
    await readOnly(page, !admin);
    await page.evaluate(async ({ url, copyKey }) => {
      const hole = await (await fetch(url)).json();
      hole.nodes[0].markdown = "Private browser answer.";
      localStorage.setItem(copyKey, JSON.stringify({ revision: hole.updated_at, hole }));
    }, { url: `/api/holes/${doc.hole_id}`, copyKey });
    await openSettings(page);
    const initialButtons = await sourceButtons(page);
    if (!admin) {
      assert.ok(await page.locator("[data-site-model-status] [data-settings-unlock]").isVisible());
      assert.doesNotMatch(await page.innerText("[data-site-model-status]"), /Site model ready/);
    }
    if (!admin && shots) await page.screenshot({ path: path.join(shots, "model-site.png") });
    flushingAdminView = admin;
    await switchTo(page, "byok");
    flushingAdminView = false;
    const expectedRoot = admin ? "Public reading material" : "Private browser answer";
    await page.locator(root, { hasText: expectedRoot }).waitFor();
    assert.match(await page.innerText("[data-byok-notice] p"), admin ? /visible to visitors/ : /only in this browser/);
    await readOnly(page, false);
    await page.locator("#byok-provider-host #settings-panel").waitFor();
    assert.equal(await page.locator("#complete-model-setup").count(), 0);
    assert.deepEqual(await sourceButtons(page), initialButtons, "source controls stay in place after switching");
    assert.equal(await page.locator("#byok-provider-host").getByRole("switch", { name: /Remember on this device/ }).count(), 1);
    await page.evaluate(() => localStorage.setItem("rh-web-api-keys", JSON.stringify({ custom_endpoint: "synthetic-only-control-value" })));
    if (!admin && shots) await page.screenshot({ path: path.join(shots, "model-browser.png") });
    flushingAdminView = admin;
    await switchTo(page, "site");
    await readOnly(page, !admin);
    await page.locator(root, { hasText: "Public reading material" }).waitFor();
    flushingAdminView = admin;
    await switchTo(page, "byok");
    flushingAdminView = false;
    await page.locator(root, { hasText: expectedRoot }).waitFor();
    await page.waitForFunction(() => document.querySelector("#api-key")?.value === "synthetic-only-control-value");
    assert.ok(await page.evaluate(() => !document.querySelector("#api-key").getAttribute("value") && !document.body.innerHTML.includes("synthetic-only-control-value")));
    if (admin) {
      assert.ok(await page.locator("#byok-clear-local-answers").isHidden());
      await page.click("#byok-clear-credentials");
      await page.waitForFunction(() => !localStorage.getItem("rh-web-api-keys"));
      await page.keyboard.press("Escape");
      await page.locator("#settings-sheet").waitFor({ state: "detached" });
      flushingAdminView = true;
      await page.click("#t-lock");
      await page.locator("body.rh-visitor").waitFor();
      await context.close();
      continue;
    }
    await page.keyboard.press("Escape");
    await page.locator("#settings-sheet").waitFor({ state: "detached" });
    let hold;
    const pending = new Promise(resolve => { hold = resolve; });
    await page.route("**/fixture/v1/chat/completions", route => { hold(route); });
    await page.locator(".card.root .nc-handle").evaluate(button => button.click());
    await page.fill(".card.root .nc-inner textarea", "Private local question");
    await Promise.all([
      page.waitForRequest("**/fixture/v1/chat/completions", { timeout: 5000 }),
      page.locator('.card.root .nc-inner .lens[data-lens="explain"]').evaluate(button => button.click()),
    ]);
    const request = await pending;
    await openSettings(page);
    const pane = await page.locator("#byok-provider-host #settings-panel").elementHandle();
    await page.evaluate(() => localStorage.setItem("rh-web-api-keys", JSON.stringify({ openrouter: "fixture" })));
    await page.click("#byok-clear-local-answers");
    await page.locator(root, { hasText: "Public reading material" }).waitFor();
    await request.fulfill({ contentType: "text/event-stream", body: 'data: {"choices":[{"delta":{"content":"Late private reply"}}]}\n\ndata: [DONE]\n\n' });
    await page.click("#byok-clear-credentials");
    await page.waitForFunction(() => !localStorage.getItem("rh-web-api-keys"));
    assert.equal(await page.evaluate(() => !!localStorage.getItem("rh-admin-key")), admin);
    assert.ok(await pane.evaluate(node => node.isConnected), "the provider pane remains mounted");
    assert.ok(await page.evaluate(key => !localStorage.getItem(key), copyKey));
    await page.keyboard.press("Escape");
    await page.locator("#settings-sheet").waitFor({ state: "detached" });
    if (!admin) {
      const before = await page.locator(root).elementHandle();
      await page.click("#t-lock");
      await page.fill("#unlock-key", TEST_ADMIN_KEY);
      await page.click("#unlock-submit");
      await page.locator("body.rh-admin").waitFor();
      await before.waitForElementState("hidden");
      await readOnly(page, false);
    }
    const beforeLock = await page.locator(root).elementHandle();
    flushingAdminView = true;
    await page.click("#t-lock");
    await page.locator("body.rh-visitor").waitFor();
    await beforeLock.waitForElementState("hidden");
    await readOnly(page, false);
    assert.ok(await page.evaluate(() => !localStorage.getItem("rh-admin-key")));
    const other = await context.newPage();
    await other.goto(url);
    await readOnly(other, false);
    await openSettings(page);
    await openSettings(other);
    await switchTo(other, "site");
    await readOnly(page, true);
    await page.locator(`${radio("site")}[aria-checked=true]`).waitFor();
    await switchTo(other, "byok");
    await readOnly(page, false);
    await page.locator(`${radio("byok")}[aria-checked=true]`).waitFor();
    await page.reload();
    await page.locator(root, { hasText: "Public reading material" }).waitFor();
    assert.ok(await page.evaluate(key => !localStorage.getItem(key) && !localStorage.getItem("rh-web-api-keys"), copyKey));
    assert.equal(await page.locator(".card:not(.root)").count(), 0);
    await context.close();
  }
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
  console.log("server model source verification passed");
} finally {
  await browser.close();
  await host.close();
}

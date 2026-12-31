/** @protects clearing browser credentials against delayed validation after unmount, switching providers and cross-tab clearing. */
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { startServerHost } from "../support/server-host.mjs";

const host = await startServerHost();
const browser = await chromium.launch();
const context = await browser.newContext();
const marker = "sk-or-v1-" + "synthetic".repeat(4);
let leaked = false;
context.on("console", msg => { if (msg.text().includes(marker)) leaked = true; });
await context.route("**/*", route => new URL(route.request().url()).origin === host.baseUrl ? route.continue() : route.abort());
await context.addInitScript(secret => {
  if (location.protocol !== "http:") return;
  if (!localStorage.getItem("rh-web-settings")) {
    localStorage.setItem("rh-web-settings", JSON.stringify({ preset: "openrouter", model_source: "byok", session_only: false }));
    localStorage.setItem("rh-web-api-keys", JSON.stringify({ openrouter: secret }));
  }
  const original = window.fetch;
  const jobs = [];
  Object.assign(window, { jobs });
  window.fetch = (input, init) => {
    if (!String(input).endsWith("/api/v1/key")) return original(input, init);
    // Deliberately ignore abort to exercise the stale-result guard.
    return new Promise(resolve => jobs.push({ signal: init.signal, finish: () => resolve(Response.json({ data: { label: "stale verdict" } })) }));
  };
}, marker);
async function open(page) {
  await page.click("#t-settings");
  await page.click("#settings-nav-model");
  await page.locator("#api-key").waitFor();
}
try {
  const page = await context.newPage();
  await page.goto(host.baseUrl);
  await open(page);
  await page.waitForFunction(() => window.jobs.length > 0);
  assert.ok(await page.evaluate(secret => {
    const input = document.querySelector("#api-key");
    return input.value === secret && !input.getAttribute("value") && !document.body.innerHTML.includes(secret);
  }, marker));
  await page.keyboard.press("Escape");
  await page.locator("#settings-sheet").waitFor({ state: "detached" });
  await page.waitForFunction(() => window.jobs.every(job => job.signal.aborted));
  await open(page);
  await page.click('[data-provider="custom_endpoint"]');
  await page.locator('#settings-panel[data-preset="custom_endpoint"]').waitFor();
  await page.waitForFunction(() => window.jobs.length >= 2 && window.jobs.every(job => job.signal.aborted));
  await page.click('[data-provider="openrouter"]');
  await page.fill("#api-key", marker + "a");
  await page.locator("#api-key").blur();
  await page.waitForFunction(() => window.jobs.some(job => !job.signal.aborted));
  const peer = await context.newPage();
  await peer.goto(host.baseUrl);
  await open(peer);
  await peer.click("#byok-clear-credentials");
  for (const tab of [peer, page]) {
    await tab.waitForFunction(() => !document.querySelector("#api-key").value && window.jobs.every(job => job.signal.aborted));
    await tab.evaluate(async () => {
      window.jobs.forEach(job => job.finish());
      await new Promise(resolve => requestAnimationFrame(() => resolve(undefined)));
    });
    assert.ok(await tab.evaluate(() => !localStorage.getItem("rh-web-api-keys") && !document.body.textContent.includes("stale verdict") && !document.querySelector("#api-key").value));
    await tab.keyboard.press("Escape");
    await open(tab);
    assert.ok(await tab.evaluate(() => !document.querySelector("#api-key").value));
  }
  assert.equal(leaked, false);
  console.log("delayed key validation and credential cleanup passed");
} finally {
  await browser.close();
  await host.close();
}

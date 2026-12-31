/** @protects settings sheet opening with zero English flash in Chinese mode, zero legacy Rabbithole brand flash in server mode, and zero pageerror across locked/unlocked and repeat opens. */
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { sampleLibrary } from "../support/knowledge-fixtures.mjs";
import { TEST_ADMIN_KEY, startMockUpstream, startServerHost } from "../support/server-host.mjs";

const upstream = await startMockUpstream({ chunkDelayMs: 5 });
const host = await startServerHost({ env: { LLM_BASE_URL: upstream.baseUrl } });
for (const hole of sampleLibrary()) await host.storage.saveHole(hole);
const browser = await chromium.launch({ args: ["--lang=zh-CN"] });

const FORBIDDEN_EN = ["Settings", "Appearance", "Quick questions", "Model", "Server", "Close settings", "Rabbithole"];

/** @param {{ lang: string, unlocked: boolean }} options */
async function checkOpen({ lang, unlocked }) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 820 }, locale: lang === "zh" ? "zh-CN" : "en-US" });
  const page = await context.newPage();
  /** @type {string[]} */
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.message));

  await page.addInitScript(({ language, adminKey }) => {
    localStorage.setItem("rh-web-settings", JSON.stringify({ output_language: language }));
    if (adminKey) localStorage.setItem("rh-admin-key", adminKey);
  }, { language: lang, adminKey: unlocked ? TEST_ADMIN_KEY : "" });

  await page.goto(host.baseUrl, { waitUntil: "networkidle" });
  await page.waitForSelector("#t-settings");

  // Install synchronous MutationObserver BEFORE opening settings to catch any intermediate English/brand text.
  await page.evaluate((forbidden) => {
    window.__flashHits = [];
    const obs = new MutationObserver((records) => {
      for (const rec of records) {
        for (const node of rec.addedNodes) {
          if (node.nodeType !== 1) continue;
          const el = /** @type {Element} */ (node);
          const sheet = el.id === "settings-sheet" ? el : el.querySelector?.("#settings-sheet");
          if (!sheet) continue;
          const identity = [...sheet.querySelectorAll(".settings-sheet-identity span")].map((s) => s.textContent?.trim());
          if (identity.includes("Rabbithole")) window.__flashHits.push(`brand:${identity.join(",")}`);
          if (document.documentElement.lang.startsWith("zh")) {
            const title = sheet.querySelector("#settings-sheet-title")?.textContent?.trim();
            const nav = [...sheet.querySelectorAll("[data-settings-section]")].map((b) => b.textContent?.trim());
            const closeLabel = sheet.querySelector("[data-settings-close]")?.getAttribute("aria-label") || "";
            for (const token of [title, ...nav, closeLabel]) {
              if (token && forbidden.includes(token)) window.__flashHits.push(`en:${token}`);
            }
          }
        }
      }
    });
    obs.observe(document.body, { childList: true, subtree: true });
  }, FORBIDDEN_EN);

  // First open + close + second open
  for (let round = 1; round <= 2; round += 1) {
    await page.click("#t-settings");
    await page.waitForSelector("#settings-sheet");
    const state = await page.evaluate(() => {
      const sheet = document.getElementById("settings-sheet");
      const body = sheet?.querySelector("#settings-pane-body");
      return {
        title: sheet?.querySelector("#settings-sheet-title")?.textContent?.trim(),
        identity: [...(sheet?.querySelectorAll(".settings-sheet-identity span") || [])].map((s) => s.textContent?.trim()),
        hasModelNav: !!sheet?.querySelector("#settings-nav-model"),
        hasAdminLlm: !!sheet?.querySelector("[data-admin-llm]"),
        hasLanguageRow: !!sheet?.querySelector("#settings-language-row [data-output-language=zh]"),
        readingControls: sheet?.querySelectorAll(".reading-settings [data-control]").length || 0,
        readingPresets: sheet?.querySelectorAll(".reading-settings [data-style]").length || 0,
        loading: [...(body?.querySelectorAll('[role="status"]') || [])]
          .find((el) => el.offsetParent !== null)?.textContent?.trim() || "",
        bodyVisible: !!body && body.offsetParent !== null,
      };
    });
    assert.equal(state.identity[0], "Return Zero", `round ${round} (${lang}, unlocked=${unlocked}): brand must be Return Zero`);
    assert.equal(state.hasModelNav, true, "Model nav must exist in server mode");
    const completeAppearance = state.readingControls === 4 && state.readingPresets === 3;
    const honestWaiting = state.bodyVisible && state.loading.length > 0 && state.readingControls === 0 && state.readingPresets === 0;
    assert.equal(completeAppearance || honestWaiting, true, "First frame must be complete or show a whole-page loading state");
    if (completeAppearance) assert.equal(state.hasLanguageRow, true, "Language controls must be present when ready");
    if (lang === "zh") assert.equal(state.title, "设置");
    else assert.equal(state.title, "Settings");
    await page.keyboard.press("Escape");
    await page.waitForSelector("#settings-sheet", { state: "detached" });
  }

  const hits = await page.evaluate(() => window.__flashHits);
  assert.deepEqual(hits, [], `detected flash (${lang}, unlocked=${unlocked}): ${hits.join("; ")}`);
  assert.deepEqual(errors, [], `pageerrors (${lang}, unlocked=${unlocked}): ${errors.join("; ")}`);
  await context.close();
}

async function checkBlockedReadyAndRetry() {
  const context = await browser.newContext({ viewport: { width: 1280, height: 820 }, locale: "zh-CN" });
  const page = await context.newPage();
  let gateRelease = (_value) => {};
  const gate = new Promise((resolve) => { gateRelease = resolve; });
  let getCount = 0;
  await context.route(/\/reading-panel-[^/]+\.js(?:\?.*)?$/, async (route) => {
    getCount += 1;
    await gate;
    await route.continue();
  });
  const moduleRequest = page.waitForRequest(/\/reading-panel-[^/]+\.js(?:\?.*)?$/);
  await page.goto(host.baseUrl, { waitUntil: "networkidle" });
  await page.focus("#t-settings");
  await page.keyboard.press("Enter");
  await page.waitForSelector("#settings-sheet");
  await moduleRequest;
  const held = await page.evaluate(() => {
    const body = document.querySelector("#settings-pane-body");
    const status = [...(body?.querySelectorAll('[role="status"]') || [])].find((el) => el.offsetParent !== null);
    return {
      bodyVisible: !!body && body.offsetParent !== null,
      status: status?.textContent?.trim() || "",
      hasTheme: !!body?.querySelector("#settings-theme-row"),
      hasLanguage: !!body?.querySelector("[data-output-language]"),
      hasReading: !!body?.querySelector("[data-face], [data-control], [data-style]"),
    };
  });
  assert.equal(held.bodyVisible, true, "blocked appearance body must be visible");
  assert.match(held.status, /正在加载阅读排版/);
  assert.equal(held.hasTheme, true);
  assert.equal(held.hasLanguage, true);
  assert.equal(held.hasReading, false);
  gateRelease();
  await page.waitForFunction(() => document.querySelectorAll('[data-control]').length === 4);
  assert.equal(getCount, 1);
  assert.equal(await page.locator('[data-style]').count(), 3);
  assert.equal(await page.locator('[data-control]').count(), 4);
  assert.equal(await page.locator('[data-output-language]').count(), 2);
  assert.equal(await page.locator(".reading-sample code").count(), 0);
  await page.keyboard.press("Escape");
  await page.waitForSelector("#settings-sheet", { state: "detached" });
  const warmReopenControls = await page.evaluate(() => {
    document.getElementById("t-settings").click();
    return document.querySelectorAll("#settings-sheet [data-control]").length;
  });
  assert.equal(warmReopenControls, 4, "warm reopen must be complete in the same task");
  await context.close();

  const recoveryContext = await browser.newContext({ viewport: { width: 1280, height: 820 }, locale: "zh-CN" });
  const recoveryPage = await recoveryContext.newPage();
  let recoveryGets = 0;
  await recoveryContext.route(/\/reading-panel-[^/]+\.js(?:\?.*)?$/, async (route) => {
    recoveryGets += 1;
    if (recoveryGets === 1) await route.abort();
    else await route.continue();
  });
  await recoveryPage.goto(host.baseUrl, { waitUntil: "networkidle" });
  await recoveryPage.click("#t-settings");
  await recoveryPage.waitForSelector('[role="alert"]');
  const recoveryRetry = recoveryPage.locator("#settings-pane-body button.composer-ghost");
  assert.equal(await recoveryRetry.isVisible(), true);
  const recoveryRequest = recoveryPage.waitForRequest(/\/reading-panel-[^/]+\.js(?:\?.*)?$/);
  await recoveryRetry.click();
  await recoveryRequest;
  await recoveryPage.waitForFunction(() => document.querySelectorAll('[data-control]').length === 4);
  assert.equal(recoveryGets, 2, "retry must recover after the second real module GET");
  assert.equal(await recoveryPage.locator('[data-control]').count(), 4, "successful retry must restore all reading controls");
  await recoveryContext.close();

  const failedContext = await browser.newContext({ viewport: { width: 1280, height: 820 }, locale: "zh-CN" });
  const failedPage = await failedContext.newPage();
  let failedGets = 0;
  await failedContext.route(/\/reading-panel-[^/]+\.js(?:\?.*)?$/, async (route) => {
    failedGets += 1;
    await route.abort();
  });
  await failedPage.goto(host.baseUrl, { waitUntil: "networkidle" });
  await failedPage.click("#t-settings");
  await failedPage.waitForSelector("#settings-sheet");
  await failedPage.waitForSelector('[role="alert"]');
  assert.equal(failedGets, 1);
  assert.ok(await failedPage.locator("#settings-theme-row").isVisible());
  const retry = failedPage.locator("#settings-pane-body button.composer-ghost");
  assert.equal(await retry.isVisible(), true);
  await retry.click();
  await failedPage.waitForSelector('[role="alert"]');
  assert.equal(failedGets, 2, "retry must issue a second module GET");
  assert.equal(await retry.isVisible(), false, "second failure must remove ineffective retry");
  assert.equal(
    await failedPage.locator('#settings-pane-body [role="alert"]').innerText(),
    "请检查网络，稍后刷新重试。",
  );
  await failedContext.close();
}

try {
  await checkBlockedReadyAndRetry();
  await checkOpen({ lang: "zh", unlocked: false });
  await checkOpen({ lang: "zh", unlocked: true });
  await checkOpen({ lang: "en", unlocked: false });
  await checkOpen({ lang: "en", unlocked: true });
  console.log("settings no-flash verification passed");
} finally {
  await browser.close();
  await host.close();
  await upstream.close();
}

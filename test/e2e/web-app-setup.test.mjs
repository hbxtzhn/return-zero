/** @protects web app setup capability contracts. */
import assert from "node:assert/strict";
import { waitForTestHook } from "../support/wait-for-test-hook.mjs";
import { waitForAsync } from "../support/wait-for-async.mjs";
import fs from "node:fs/promises";
import path from "node:path";
import { extractSnapshotPayload } from "../../src/core/portable-import.js";
import { serializeForInlineScript } from "../../src/core/utils.js";
import { MOCK_MODEL, corsHeaders, routeProvider, seedConfiguredOpenRouter } from "../support/provider-mock.mjs";
import { ROOT, assertActionRow, bootWebApp } from "../support/web-app-harness.mjs";
const MOCK_KEY = `sk-or-v1-${"x".repeat(64)}`;
const BAD_KEY = `sk-or-v1-${"y".repeat(64)}`;
const PROVIDER_URL = "https://openrouter.ai/api/v1/chat/completions";
const KEY_URL = "https://openrouter.ai/api/v1/key";
const MODEL_URL = "https://openrouter.ai/api/v1/models";
const app = await bootWebApp();
const { browser, baseUrl } = app;
try {
  await verifyThemeBeforeAppRuntime();
  await verifyMobileSetupExperience();
  await verifyLandingAndComposer();
  await verifyReducedMotionOverlays();
  await verifySetupReadinessInvalidation();
  await verifyComboboxCatalogStates();
  await verifyAskKeyUxAndRail();
  console.log("web app verification passed");
} finally {
  await app.close();
}
async function verifyReducedMotionOverlays() {
  const context = await browser.newContext({ reducedMotion: "reduce" });
  await seedConfiguredOpenRouter(context);
  try {
    const page = await context.newPage();
    await routeProvider(page, { streams: [["# Reduced motion root\n\nUsable without animation."]] });
    await page.goto(baseUrl, { waitUntil: "networkidle" });
    await page.click("#blank-start-new");
    await page.waitForSelector("#composer-modal:not([hidden])");
    assert.deepEqual(await page.locator("#composer-card").evaluate((card) => {
      const styles = getComputedStyle(card);
      return { opacity: styles.opacity, transform: styles.transform, animationName: styles.animationName };
    }), { opacity: "1", transform: "none", animationName: "none" }, "reduced motion should reveal the composer without relying on its entrance animation");
    await page.fill("#composer-input", "Check reduced motion");
    await page.click("#composer-primary");
    await waitForCanvasText(page, "Usable without animation.");
    assert.equal(await page.locator(".card.root").evaluate((node) => getComputedStyle(node).opacity), "1", "reduced motion should render the generated root without an entrance transition");
    await page.click("#t-settings");
    await page.waitForSelector("#settings-sheet");
    assert.equal(await page.locator("#settings-sheet").evaluate((popover) => getComputedStyle(popover).opacity), "1", "reduced motion should leave settings usable when its entrance animation is disabled");
  } finally {
    await context.close();
  }
}
async function verifyMobileSetupExperience() {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    hasTouch: true,
    isMobile: true,
  });
  try {
    const page = await context.newPage();
    await routeProvider(page);
    await page.goto(baseUrl, { waitUntil: "networkidle" });
    await page.click("#blank-start-setup");
    await page.waitForSelector("#settings-sheet");
    const initial = await page.locator("#settings-sheet").evaluate((surface) => {
      const input = document.getElementById("api-key");
      const rect = surface.getBoundingClientRect();
      const inputRect = input.getBoundingClientRect();
      const viewport = window.visualViewport;
      return {
        surface: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
        viewport: { left: viewport?.offsetLeft || 0, top: viewport?.offsetTop || 0, width: viewport?.width || innerWidth, height: viewport?.height || innerHeight },
        inputFontSize: parseFloat(getComputedStyle(input).fontSize),
        inputHeight: inputRect.height,
        attributes: [input.autocapitalize, input.getAttribute("autocorrect"), input.inputMode, input.enterKeyHint],
      };
    });
    assert(initial.inputFontSize >= 16, `mobile API key text must stay at least 16px to prevent iOS focus zoom (got ${initial.inputFontSize}px)`);
    assert(initial.inputHeight >= 44, `mobile API key field must meet the touch target floor (got ${initial.inputHeight}px)`);
    assert.deepEqual(initial.attributes, ["none", "off", "text", "done"], "mobile key entry should disable destructive text transformations and expose a Done key");
    assert(initial.surface.left >= initial.viewport.left && initial.surface.right <= initial.viewport.left + initial.viewport.width, `setup surface must fit the mobile visual viewport (${JSON.stringify(initial)})`);
    await page.focus("#api-key");
    const pasteAllowed = await page.locator("#api-key").evaluate((input, key) => {
      const transfer = new DataTransfer();
      transfer.setData("text/plain", key);
      const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: transfer });
      const allowed = input.dispatchEvent(event);
      if (allowed) {
        input.setRangeText(transfer.getData("text/plain"), input.selectionStart || 0, input.selectionEnd || 0, "end");
        input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertFromPaste", data: key }));
      }
      return allowed;
    }, MOCK_KEY);
    assert.equal(pasteAllowed, true, "the key field must not cancel native paste");
    await page.waitForSelector("#api-key-status.valid");
    assert.equal(await page.inputValue("#api-key"), MOCK_KEY, "a pasted OpenRouter key must remain intact");
    await page.setViewportSize({ width: 390, height: 430 });
    await page.waitForFunction(() => {
      const surface = document.getElementById("settings-sheet");
      const viewport = window.visualViewport;
      return surface && viewport && surface.getBoundingClientRect().height <= viewport.height - 15;
    });
    const keyboardSized = await page.locator("#settings-sheet").evaluate((surface) => {
      const rect = surface.getBoundingClientRect();
      const viewport = window.visualViewport;
      const body = document.getElementById("settings-pane-body");
      return { top: rect.top, bottom: rect.bottom, viewportTop: viewport.offsetTop, viewportBottom: viewport.offsetTop + viewport.height, scrollable: body.scrollHeight > body.clientHeight };
    });
    assert(keyboardSized.top >= keyboardSized.viewportTop && keyboardSized.bottom <= keyboardSized.viewportBottom, `setup surface must remain reachable when the keyboard shrinks the visual viewport (${JSON.stringify(keyboardSized)})`);
    assert.equal(keyboardSized.scrollable, true, "keyboard-sized setup should scroll internally instead of escaping the viewport");
  } finally {
    await context.close();
  }
}
async function verifyThemeBeforeAppRuntime() {
  const cases = [
    { system: "dark", saved: "", expected: "dark", background: "rgb(26, 25, 24)" },
    { system: "light", saved: "", expected: "light", background: "rgb(245, 243, 238)" },
    { system: "light", saved: "dark", expected: "dark", background: "rgb(26, 25, 24)" },
    { system: "dark", saved: "light", expected: "light", background: "rgb(245, 243, 238)" },
  ];
  for (const testCase of cases) {
    const context = await browser.newContext({ colorScheme: /** @type {"light" | "dark"} */ (testCase.system) });
    try {
      await context.addInitScript((saved) => {
        if (saved) localStorage.setItem("rh-theme", saved);
      }, testCase.saved);
      const page = await context.newPage();
      await page.route("**/app.js*", (route) => route.abort());
      await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
      const initialTheme = await page.evaluate(() => ({
        attribute: document.documentElement.getAttribute("data-theme"),
        background: getComputedStyle(document.documentElement).backgroundColor,
        colorScheme: getComputedStyle(document.documentElement).colorScheme,
        appStarted: !!window.__rabbitholeTest,
      }));
      assert.deepEqual(initialTheme, {
        attribute: testCase.expected,
        background: testCase.background,
        colorScheme: testCase.expected,
        appStarted: false,
      }, `theme should be correct before app.js for ${JSON.stringify(testCase)}`);
    } finally {
      await context.close();
    }
  }
}
async function verifyLandingAndComposer() {
  const context = await browser.newContext();
  await context.addInitScript(() => {
    const documentKeydowns = new Set();
    const intervals = new Set();
    const add = EventTarget.prototype.addEventListener;
    const remove = EventTarget.prototype.removeEventListener;
    EventTarget.prototype.addEventListener = function(type, callback, options) {
      if (this === document && type === "keydown") documentKeydowns.add(callback);
      return add.call(this, type, callback, options);
    };
    EventTarget.prototype.removeEventListener = function(type, callback, options) {
      if (this === document && type === "keydown") documentKeydowns.delete(callback);
      return remove.call(this, type, callback, options);
    };
    const createInterval = window.setInterval;
    const clearInterval = window.clearInterval;
    window.setInterval = /** @type {any} */ ((...args) => {
      const id = (/** @type {any} */ (createInterval))(...args);
      intervals.add(id);
      return id;
    });
    window.clearInterval = (id) => {
      intervals.delete(id);
      return clearInterval(id);
    };
    window.__rabbitholeOwnedResourceCounts = () => ({
      documentKeydowns: documentKeydowns.size,
      intervals: intervals.size,
    });
  });
  const page = await context.newPage();
  await page.route(KEY_URL, (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data: { label: "test key" } }) }));
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  await page.waitForSelector("#blank-start:not([hidden])");
  assert.equal(await page.locator("#composer-modal").isVisible(), false, "first load should wait for model setup instead of opening the composer");
  assert.equal(await page.locator("#blank-start-new").isDisabled(), false, "New document should remain actionable before setup");
  assert.equal(await page.locator("#blank-start-setup").innerText(), "Set up AI");
  await assertActionRow(page.locator("#blank-start button"), 2, 34, { equalWidth: true, stacked: true });
  assert.equal(await page.locator(".blank-project-link").count(), 0, "the blank canvas should leave project links to the toolbar menu");
  assert.match(await page.getAttribute("#blank-start-new", "aria-describedby"), /blank-start-status/);
  assert.equal(await page.locator("#blank-start-status").isVisible(), false, "setup guidance should not remain as persistent copy");
  await page.hover("#blank-start-new-wrap");
  assert.deepEqual(await page.locator("#blank-start-status").evaluate((tooltip) => ({
    role: tooltip.getAttribute("role"),
    opacity: getComputedStyle(tooltip).opacity,
    visibility: getComputedStyle(tooltip).visibility,
    transitionDuration: getComputedStyle(tooltip).transitionDuration,
    transitionDelay: getComputedStyle(tooltip).transitionDelay,
  })), { role: "tooltip", opacity: "1", visibility: "visible", transitionDuration: "0s", transitionDelay: "0s" }, "New document setup guidance should appear immediately as a tooltip");
  await page.click("#blank-start-new");
  await page.waitForSelector("#settings-sheet");
  assert.deepEqual(await page.locator(".provider-row .provider-copy strong").allTextContents(), ["OpenRouter", "Custom endpoint"]);
  assert.equal(await page.getAttribute('[data-provider="openrouter"]', "aria-checked"), "true", "setup should select OpenRouter by default");
  assert.equal(await page.locator("#api-key").count(), 1, "setup should open the full OpenRouter form immediately");
  assert.equal(await page.locator(".transcription-model-section").count(), 0, "first-run setup should defer PDF transcription");
  assert.equal(await page.locator("#transcribe-model").count(), 0, "first-run setup should have no transcription control");
  assert.equal(await page.getAttribute('[data-provider="openrouter"]', "aria-checked"), "true");
  assert.equal(await page.locator("#composer-modal").isVisible(), false, "New document should open setup, not the composer, before readiness");
  await page.fill("#api-key", MOCK_KEY);
  await page.waitForSelector("#api-key-status.valid");
  assert.equal(await page.locator("#blank-start-new").isDisabled(), false, "New document should stay actionable while setup awaits explicit completion");
  await page.click("#complete-model-setup");
  await page.waitForSelector("#settings-sheet", { state: "detached" });
  assert.equal(await page.locator("#blank-start-new").isDisabled(), false);
  assert.ok(await page.locator("#blank-start-setup").isHidden());
  assert.equal(await page.locator("#blank-start-status").isVisible(), false, "setup tooltip should stay hidden once creation is enabled");
  await page.keyboard.press("N");
  await page.waitForSelector("#composer-modal:not([hidden])");
  assert.deepEqual(await page.locator("#composer-card").evaluate((dialog) => ({
    role: dialog.getAttribute("role"),
    modal: dialog.getAttribute("aria-modal"),
    labelledby: dialog.getAttribute("aria-labelledby"),
  })), { role: "dialog", modal: "true", labelledby: "composer-title" }, "Dialog should enforce the composer modal semantics");
  assert.equal(await page.locator("body").evaluate((body) => body.classList.contains("rail-open")), false, "sidebar should be closed by default");
  assert.equal(await page.getAttribute("#t-rail", "aria-expanded"), "false", "sidebar toggle should expose its default collapsed state");
  await page.evaluate(() => localStorage.setItem("rh-rail-open", "1"));
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForSelector("#blank-start:not([hidden])");
  await page.keyboard.press("N");
  await page.waitForSelector("#composer-modal:not([hidden])");
  assert.equal(await page.locator("body").evaluate((body) => body.classList.contains("rail-open")), false, "the sidebar should start closed");
  assert.equal(await page.locator(".web-home").count(), 0, "form-based home page must be gone");
  assert.equal(await page.locator("#tb-tools .toolbar-brand").count(), 1, "browser toolbar should carry the Rabbithole mark");
  assert.equal(await page.locator("#tb-view, #t-reader, #t-canvas").count(), 0,
    "there is no view selector: canvas is home and the reader opens from a card");
  const toolbarConformance = await page.locator("#taskbar button").evaluateAll((buttons) => buttons.map((button) => ({
    id: button.id,
    type: button.getAttribute("type"),
    name: button.getAttribute("aria-label") || button.textContent.trim(),
  })));
  assert(toolbarConformance.length > 0, "reader and canvas toolbars should render buttons");
  assert(toolbarConformance.every(({ type }) => type === "button"), `every toolbar button should declare type=button (${JSON.stringify(toolbarConformance)})`);
  assert(toolbarConformance.every(({ name }) => name.length > 0), `every toolbar button should have an accessible name (${JSON.stringify(toolbarConformance)})`);
  const toolbarIconSystem = await page.locator("#taskbar .tool-icon svg").evaluateAll((icons) => icons.map((icon) => ({ width: icon.getAttribute("width"), height: icon.getAttribute("height") })));
  assert(toolbarIconSystem.length >= 8, "toolbar actions should use the shared SVG icon system");
  assert(toolbarIconSystem.every(({ width, height }) => width === "16" && height === "16"), `toolbar glyph boxes should stay 16×16: ${JSON.stringify(toolbarIconSystem)}`);
  const toolbarOpticalBounds = await page.evaluate(() => Object.fromEntries(["t-rail", "t-new"].map((id) => {
    const button = document.getElementById(id);
    const svg = button.querySelector("svg");
    const box = svg.getBBox();
    const ctm = svg.getScreenCTM();
    return [id, {
      width: box.width * Math.hypot(ctm.a, ctm.b),
      height: box.height * Math.hypot(ctm.c, ctm.d),
      dx: ctm.a * (box.x + box.width / 2) + ctm.c * (box.y + box.height / 2) + ctm.e - (button.getBoundingClientRect().left + button.offsetWidth / 2),
      dy: ctm.b * (box.x + box.width / 2) + ctm.d * (box.y + box.height / 2) + ctm.f - (button.getBoundingClientRect().top + button.offsetHeight / 2),
    }];
  })));
  assert(
    Math.abs(toolbarOpticalBounds["t-rail"].width - toolbarOpticalBounds["t-new"].width) < 1 &&
      Math.abs(toolbarOpticalBounds["t-rail"].height - toolbarOpticalBounds["t-new"].height) < 1,
    `sidebar and compose glyphs should have matching optical bounds: ${JSON.stringify(toolbarOpticalBounds)}`
  );
  assert(
    Math.abs(toolbarOpticalBounds["t-rail"].dx) < 0.25 && Math.abs(toolbarOpticalBounds["t-rail"].dy) < 0.25,
    `sidebar glyph should stay optically centered: ${JSON.stringify(toolbarOpticalBounds["t-rail"])}`
  );
  assert((await page.locator("#t-new svg path").count()) >= 2, "New document should use a multi-part compose silhouette with no plus glyph");
  // One start field reads its text as a question, a link, or a document; the
  // file path stays a click away beside it.
  assert.equal(await page.locator("#composer-input").count(), 1, "new Rabbithole should offer one start field");
  assert.equal(await page.locator("#composer-file").count(), 1, "the open-file path should sit beside the start field");
  assert.equal(await page.locator("#composer-title").innerText(), "Start exploring");
  assert.equal(await page.locator(".composer-title-mark svg").count(), 1, "composer title should include the rabbit mark");
  assert.equal(await page.locator(".composer-start-head p").count(), 0, "the composer should not add explanatory copy above the field");
  assert.equal(await page.locator(".intent-chip, .composer-subline, .composer-examples").count(), 0, "ambiguous intent controls should be gone");
  assert.equal(await page.locator("#composer-stream, #composer-question").count(), 0, "the composer should not contain a separate answer surface");
  assert.equal(await page.locator("#composer-primary").innerText(), "Start");
  await page.fill("#composer-input", "What would you like to understand?");
  assert.equal(await page.locator("#composer-primary").innerText(), "Ask");
  await page.fill("#composer-input", "https://arxiv.org/abs/1706.03762");
  assert.equal(await page.locator("#composer-primary").innerText(), "Import web page");
  await page.fill("#composer-input", "# Pasted\n\nFirst line");
  assert.equal(await page.locator("#composer-primary").innerText(), "Import document");
  await page.focus("#composer-input");
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  assert.equal(await page.inputValue("#composer-input"), "# Pasted\n\nFirst line\n", "plain Enter should add a line to pasted documents instead of submitting them");
  await page.fill("#composer-input", "");
  assert.match(await page.getAttribute("#file-md", "accept"), /\.pdf/);
  assert.match(await page.getAttribute("#file-md", "accept"), /\.md/);
  await page.keyboard.press("Escape");
  await page.waitForSelector("#composer-modal[hidden]", { state: "attached" });
  const noHoles = await page.evaluate(() => window.__rabbitholeTest.listStoredHoles());
  assert.equal(noHoles.length, 0, "dismissing the composer must not create an Untitled hole");
  await page.waitForSelector("#blank-start:not([hidden])");
  // The bunny mark is the way home (the knowledge graph); the old project
  // menu and its star count are gone.
  assert.equal(await page.getAttribute("#t-project", "aria-label"), "Back to graph");
  assert.equal(await page.getAttribute("#t-project", "aria-haspopup"), null);
  assert.equal(await page.locator("#project-menu").count(), 0, "the project menu should be gone");
  await page.click("#t-project");
  await page.waitForSelector("#blank-start:not([hidden])");
  assert.equal(await page.locator("#graph").isVisible(), false, "with no documents home stays the blank start");
  assert.equal(await page.locator("#blank-start-new kbd").innerText(), "N", "blank-state CTA should teach the N shortcut");
  const blankOffset = await page.evaluate(() => {
    const rect = document.getElementById("blank-start").getBoundingClientRect();
    const railOpen = document.body.classList.contains("rail-open");
    const canvasLeft = railOpen ? document.getElementById("web-rail").getBoundingClientRect().right : 0;
    return Math.abs((rect.left + rect.right) / 2 - (canvasLeft + window.innerWidth) / 2);
  });
  assert(blankOffset <= 1, `blank-state CTA should sit centered over the free canvas, off by ${blankOffset.toFixed(1)}px`);
  await page.focus("#blank-start-new");
  await page.keyboard.press("N");
  await page.waitForSelector("#composer-modal:not([hidden])");
  await page.waitForFunction(() => document.activeElement?.id === "composer-input");
  await page.focus("#composer-primary");
  await page.fill("#composer-input", "Ready");
  await page.focus("#composer-primary");
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement?.id), "composer-input", "Tab should wrap from the last visible composer control to the first");
  await page.keyboard.press("Shift+Tab");
  assert.equal(await page.evaluate(() => document.activeElement?.id), "composer-primary", "Shift+Tab should wrap from the first visible composer control to the last");
  await page.fill("#composer-input", "");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#composer-modal[hidden]", { state: "attached" });
  assert.equal(await page.evaluate(() => document.activeElement?.id), "blank-start-new", "the N shortcut should restore focus to the visible new-Rabbithole trigger");
  await page.waitForSelector("#blank-start:not([hidden])");
  await page.click("#t-new");
  await page.waitForSelector("#composer-modal:not([hidden])");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#composer-modal[hidden]", { state: "attached" });
  assert.equal(await page.evaluate(() => document.activeElement?.id), "t-new", "Escape should restore focus to the toolbar trigger");
  await page.click("#blank-start-new");
  await page.waitForSelector("#composer-modal:not([hidden])");
  await page.locator("#composer-modal").click({ position: { x: 2, y: 2 } });
  await page.waitForSelector("#composer-modal[hidden]", { state: "attached" });
  assert.equal(await page.evaluate(() => document.activeElement?.id), "blank-start-new", "backdrop dismissal should restore focus to its trigger");
  const pastedMarkdown = "# First hole\n\nEuler identity $e^{i\\pi}+1=0$.\n";
  const first = await createPastedDocument(page, pastedMarkdown);
  const pastedHole = await page.evaluate(() => window.__rabbitholeTest.readStoredHole());
  assert.equal(pastedHole.title, "First hole", "pasted Markdown should infer its Rabbithole title from the first heading");
  assert.equal(pastedHole.nodes.find((node) => node.id === pastedHole.root_id)?.markdown, pastedMarkdown, "the paste path should preserve Markdown verbatim");
  await page.waitForSelector(".card.root .card-badge svg");
  assert.equal(await page.locator(".card.root .card-badge").innerText(), "", "root document badge should use the shared bunny SVG, not emoji");
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForFunction((id) => window.__rabbitholeTest?.currentHoleId() === id, first);
  const second = await createDocument(page, "# Second hole\n\nA second saved document.");
  assert.notEqual(first, second, "creating a second document should open a distinct hole");
  assert.equal(await page.locator(".rail-row").first().getAttribute("data-hole"), second, "a newly created Rabbithole should appear at the top immediately");
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForFunction((id) => window.__rabbitholeTest?.currentHoleId() === id, second);
  await page.goto(`${baseUrl}/${first}?path-wins=1`, { waitUntil: "networkidle" });
  await page.waitForFunction((id) => window.__rabbitholeTest?.currentHoleId() === id, first);
  await page.evaluate((deletedId) => localStorage.setItem("rh-last-hole", deletedId), second);
  // Home is the knowledge graph: an address without a document never reopens
  // the last-opened one; an address naming a document still opens it.
  await page.goto(`${baseUrl}/?last=second`, { waitUntil: "networkidle" });
  await page.waitForSelector("#graph .graph-plate");
  await waitForTestHook(page, "currentHoleId");
  assert.equal(await page.evaluate(() => window.__rabbitholeTest.currentHoleId()), null, "home shows the graph, not the last-opened document");
  await page.goto(`${baseUrl}/${second}`, { waitUntil: "networkidle" });
  await page.waitForFunction((id) => window.__rabbitholeTest?.currentHoleId() === id, second);
  await ensureRailOpen(page);
  const railIcon = await page.evaluate(() => ({
    active: document.getElementById("t-rail").classList.contains("rail-on"),
    expanded: document.getElementById("t-rail").getAttribute("aria-expanded"),
    fillCount: document.querySelectorAll("#t-rail .rail-fill").length,
    background: getComputedStyle(document.getElementById("t-rail")).backgroundColor,
  }));
  assert.equal(railIcon.expanded, "true");
  assert.equal(railIcon.active, true, "rail toggle should expose its active state while the rail is open");
  assert.equal(railIcon.fillCount, 0, "rail toggle should keep one unchanged icon in both states");
  assert.notEqual(railIcon.background, "rgba(0, 0, 0, 0)", "open rail toggle should be visibly highlighted");
  const zoomGeometry = await page.evaluate(() => {
    const out = document.getElementById("t-zout").getBoundingClientRect();
    const label = document.getElementById("zoom-label").getBoundingClientRect();
    const inside = document.getElementById("t-zin").getBoundingClientRect();
    return { outWidth: out.width, inWidth: inside.width, labelWidth: label.width, leftGap: label.left - out.right, rightGap: inside.left - label.right };
  });
  assert(zoomGeometry.outWidth === 24 && zoomGeometry.inWidth === 24 && zoomGeometry.labelWidth <= 40, `zoom controls should share the toolbar's icon target while staying compact: ${JSON.stringify(zoomGeometry)}`);
  assert(Math.abs(zoomGeometry.leftGap) <= 1 && Math.abs(zoomGeometry.rightGap) <= 1, `zoom controls should keep a tight, even internal rhythm: ${JSON.stringify(zoomGeometry)}`);
  assert.equal(await page.locator(`.rail-row[data-hole="${second}"] .rail-delete`).count(), 1);
  let postBaselineLoads = 0;
  page.on("load", () => { postBaselineLoads += 1; });
  const documentToken = await page.evaluate(() => {
    window.__rabbitholeDocumentToken = crypto.randomUUID();
    return window.__rabbitholeDocumentToken;
  });
  const ownedResourceBaseline = await page.evaluate(() => window.__rabbitholeOwnedResourceCounts());
  await page.locator(`.rail-row[data-hole="${first}"] .rail-open`).click();
  await page.waitForFunction((id) => window.__rabbitholeTest?.currentHoleId() === id, first);
  await ensureRailOpen(page);
  await page.locator(`.rail-row[data-hole="${second}"] .rail-open`).click();
  await page.waitForFunction((id) => window.__rabbitholeTest?.currentHoleId() === id, second);
  await ensureRailOpen(page);
  await page.locator(`.rail-row[data-hole="${first}"] .rail-open`).click();
  await page.waitForFunction((id) => window.__rabbitholeTest?.currentHoleId() === id, first);
  await page.goBack({ waitUntil: "commit" });
  await page.waitForFunction((id) => window.__rabbitholeTest?.currentHoleId() === id, second);
  await page.goForward({ waitUntil: "commit" });
  await page.waitForFunction((id) => window.__rabbitholeTest?.currentHoleId() === id, first);
  assert.equal(postBaselineLoads, 0, "rail switching must not navigate or reload the document");
  assert.equal(await page.evaluate(() => window.__rabbitholeDocumentToken), documentToken, "rail switching must preserve document identity");
  assert.deepEqual(
    await page.evaluate(() => window.__rabbitholeOwnedResourceCounts()),
    ownedResourceBaseline,
    "repeated switching must retain one stable set of document key handlers and intervals",
  );
  assert.equal(ownedResourceBaseline.intervals, 1, "one hole runtime must own exactly one loading-status interval");
  assert.equal(new URL(page.url()).pathname, `/${first}`);
  assert.equal(await page.locator(".rail-row.current").getAttribute("data-hole"), first);
  await ensureRailOpen(page);
  await page.locator(`.rail-row[data-hole="${second}"]`).hover();
  await page.locator(`.rail-row[data-hole="${second}"] .rail-delete`).click();
  await page.waitForSelector("#web-toast.visible");
  assert.equal(await page.locator("#web-toast [data-notice-action]").innerText(), "Undo");
  await page.click("#web-toast [data-notice-action]");
  await waitForAsync(page, async (id) => (await window.__rabbitholeTest.listStoredHoles()).some((hole) => hole.hole_id === id), second);
  assert.equal(await page.locator(`.rail-row[data-hole="${second}"]`).count(), 1, "rail delete Undo should restore the deleted Rabbithole");
  await page.locator(`.rail-row[data-hole="${second}"]`).hover();
  await page.locator(`.rail-row[data-hole="${second}"] .rail-delete`).click();
  await waitForAsync(page, async (id) => !(await window.__rabbitholeTest.listStoredHoles()).some((hole) => hole.hole_id === id), second);
  await page.evaluate((deletedId) => localStorage.setItem("rh-last-hole", deletedId), second);
  await page.goto(`${baseUrl}/?last=deleted`, { waitUntil: "networkidle" });
  // A stale last-opened id is harmless: home is the graph of what is stored.
  await page.waitForSelector("#graph .graph-plate");
  assert.deepEqual(await page.$$eval("#graph .graph-plate-group", (plates) => plates.map((plate) => plate.getAttribute("data-hole"))), [first]);
  await context.close();
}
async function verifyComboboxCatalogStates() {
  const fixture = { data: [
    { id: MOCK_MODEL, name: "Anthropic: Claude Sonnet 5", pricing: { prompt: "0.000003", completion: "0.000015" } },
    { id: "openai/gpt-5", name: "OpenAI: GPT-5", pricing: { prompt: "0.00000125", completion: "0.00001" } },
  ] };
  const delayed = await browser.newContext();
  const delayedPage = await delayed.newPage();
  await delayedPage.route(MODEL_URL, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 250));
    await route.fulfill({ status: 200, headers: { ...corsHeaders(), "Content-Type": "application/json" }, body: JSON.stringify(fixture) });
  });
  await openFreshSettings(delayedPage);
  await delayedPage.focus("#model-select");
  await delayedPage.keyboard.press("Enter");
  assert.match(await delayedPage.locator("#model-select-listbox").innerText(), /Loading models/);
  const comboA11y = await delayedPage.locator("#model-select-input").evaluate((input) => ({
    role: input.getAttribute("role"), expanded: input.getAttribute("aria-expanded"), controls: input.getAttribute("aria-controls"),
  }));
  assert.deepEqual(comboA11y, { role: "combobox", expanded: "true", controls: "model-select-listbox" });
  await delayedPage.waitForSelector("#model-select-listbox [role=option]");
  assert.equal(await delayedPage.getAttribute("#model-select-listbox", "role"), "listbox");
  await delayedPage.waitForFunction(() => document.querySelector(".model-combobox-surface")
    ?.getAnimations().every((animation) => animation.playState !== "running"));
  const comboGap = await delayedPage.evaluate(() => {
    const trigger = document.getElementById("model-select").getBoundingClientRect();
    const surface = document.querySelector(".model-combobox-surface");
    const box = surface.getBoundingClientRect();
    const token = parseFloat(getComputedStyle(surface).getPropertyValue("--surface-gap"));
    return { actual: box.top >= trigger.bottom ? box.top - trigger.bottom : trigger.top - box.bottom, token };
  });
  assert(Math.abs(comboGap.actual - comboGap.token) <= 1, `Combobox should consume the surface gap token, got ${comboGap.actual}px`);
  await delayedPage.fill("#model-select-input", "gpt");
  const activeId = await delayedPage.getAttribute("#model-select-input", "aria-activedescendant");
  assert(activeId && await delayedPage.locator(`#${activeId}[role=option].active`).count() === 1, "editable Combobox should track its visual option with aria-activedescendant");
  await delayedPage.keyboard.press("ArrowDown");
  assert.equal(await delayedPage.evaluate(() => document.activeElement?.id), "model-select-input", "arrow navigation should keep focus in the search input");
  await delayedPage.keyboard.press("Enter");
  assert.equal(await delayedPage.locator("#model-select-listbox").count(), 0);
  assert.equal(await delayedPage.evaluate(() => document.activeElement?.id), "model-select", "keyboard commit should restore trigger focus");
  assert.equal((await delayedPage.evaluate(() => JSON.parse(localStorage.getItem("rh-web-settings")))).model, "openai/gpt-5");
  await delayed.close();
  const failed = await browser.newContext();
  const failedPage = await failed.newPage();
  let catalogAttempts = 0;
  await failedPage.route(MODEL_URL, async (route) => {
    catalogAttempts += 1;
    await route.fulfill(catalogAttempts === 1
      ? { status: 503, headers: corsHeaders(), body: "unavailable" }
      : { status: 200, headers: { ...corsHeaders(), "Content-Type": "application/json" }, body: JSON.stringify(fixture) });
  });
  await openFreshSettings(failedPage);
  await failedPage.click("#model-select");
  await failedPage.waitForSelector(".combobox-error");
  await failedPage.fill("#model-select-input", "vendor/exact-model");
  assert.equal(await failedPage.locator("[role=option][data-free-text=true]").count(), 1, "failed catalogs should retain the exact-id path");
  await failedPage.fill("#model-select-input", "");
  await failedPage.click("[data-combobox-retry]");
  await failedPage.waitForSelector(".model-option[data-value='openai/gpt-5']");
  assert.equal(catalogAttempts, 2, "retry should invoke load again and recover");
  await failed.close();
  const empty = await browser.newContext();
  const emptyPage = await empty.newPage();
  await emptyPage.route(MODEL_URL, (route) => route.fulfill({ status: 200, headers: { ...corsHeaders(), "Content-Type": "application/json" }, body: JSON.stringify({ data: [] }) }));
  await openFreshSettings(emptyPage);
  await emptyPage.click("#model-select");
  await emptyPage.waitForSelector(".combobox-empty");
  assert.match(await emptyPage.locator(".combobox-empty").innerText(), /returned no models/i);
  await emptyPage.fill("#model-select-input", "vendor/exact-model");
  await emptyPage.keyboard.press("Enter");
  assert.equal((await emptyPage.evaluate(() => JSON.parse(localStorage.getItem("rh-web-settings")))).model, "vendor/exact-model", "empty catalogs should commit free text");
  await empty.close();
}
async function verifySetupReadinessInvalidation() {
  const catalog = { data: [
    { id: MOCK_MODEL, name: "Anthropic: Claude Sonnet 5", pricing: { prompt: "0.000003", completion: "0.000015" } },
    { id: "openai/gpt-5", name: "OpenAI: GPT-5", pricing: { prompt: "0.00000125", completion: "0.00001" } },
  ] };
  const context = await browser.newContext();
  await seedConfiguredOpenRouter(context);
  const page = await context.newPage();
  await page.route(KEY_URL, (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data: { label: "test key" } }) }));
  await page.route(MODEL_URL, (route) => route.fulfill({ status: 200, headers: { ...corsHeaders(), "Content-Type": "application/json" }, body: JSON.stringify(catalog) }));
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  assert.equal(await page.locator("#blank-start-new").isDisabled(), false, "matching setup fingerprint should unlock creation");
  await openFreshSettings(page);
  await page.click('[data-provider="custom_endpoint"]');
  assert.equal(await page.locator("#blank-start-new").isDisabled(), false, "changing provider should keep New document actionable");
  assert.equal(await page.locator("#blank-start-setup").innerText(), "Set up AI", "changing provider should invalidate completed setup");
  await page.click('[data-provider="openrouter"]');
  assert.equal(await page.locator("#blank-start-new").isDisabled(), false, "returning to the completed provider fingerprint should restore readiness");
  await page.click("#model-select");
  await page.waitForSelector(".model-option[data-value='openai/gpt-5']");
  await page.click(".model-option[data-value='openai/gpt-5']");
  assert.equal(await page.locator("#blank-start-new").isDisabled(), false, "changing model should keep New document actionable");
  assert.equal(await page.locator("#blank-start-setup").innerText(), "Set up AI", "changing model should invalidate completed setup");
  assert.equal(await page.locator("#complete-model-setup").count(), 1, "model invalidation should immediately offer setup completion");
  await page.click("#model-select");
  await page.waitForSelector(`.model-option[data-value='${MOCK_MODEL}']`);
  await page.click(`.model-option[data-value='${MOCK_MODEL}']`);
  assert.equal(await page.locator("#blank-start-new").isDisabled(), false, "restoring the completed model fingerprint should restore readiness");
  await context.close();
}
async function openFreshSettings(page) {
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  await page.keyboard.press("Escape");
  await page.click("#t-settings");
  await page.waitForSelector("#settings-sheet");
  assert.equal(await page.getAttribute("#t-settings", "aria-expanded"), "true", "settings trigger must expose the open sheet state");
  assert.equal(await page.getAttribute("#t-settings", "aria-controls"), "settings-sheet", "settings trigger must control only the live surface");
  await page.click('[data-settings-section="model"]');
  await page.waitForSelector("#settings-panel");
}
async function openFreshSetup(page) {
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  await page.click("#blank-start-setup");
  await page.waitForSelector("#settings-sheet");
  assert.equal(await page.getAttribute("#blank-start-setup", "aria-expanded"), "true", "setup trigger must expose the open first-run surface");
  assert.equal(await page.getAttribute("#blank-start-setup", "aria-controls"), "settings-sheet", "setup trigger must control only the live surface");
}
async function verifyAskKeyUxAndRail() {
  const context = await browser.newContext();
  const page = await context.newPage();
  await routeProvider(page, {
    keyStatus: (key) => key === MOCK_KEY ? 200 : 401,
    providerDelayMs: 750,
    streams: [[
      "# Attention mechanism\n\n",
      "Attention compares tokens, scores their relevance, and mixes information according to those scores.",
    ]],
  });
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  await page.click("#blank-start-setup");
  assert.equal(await page.getAttribute("#api-key-toggle", "aria-pressed"), "false");
  await page.click("#api-key-toggle");
  assert.equal(await page.getAttribute("#api-key", "type"), "text", "shared settings should reveal the key");
  assert.equal(await page.getAttribute("#api-key-toggle", "aria-pressed"), "true");
  await page.click("#api-key-toggle");
  assert.equal(await page.getAttribute("#api-key", "type"), "password", "shared settings should hide the key again");
  assert.equal(await page.isChecked("#session-only"), true, "remember-on-this-device should default on");
  await page.fill("#api-key", "sk-ant-fake-key");
  await page.waitForSelector("text=That looks like an Anthropic key");
  await page.fill("#api-key", BAD_KEY);
  await page.waitForSelector(".key-status.invalid");
  await page.fill("#api-key", MOCK_KEY);
  await page.waitForSelector("#api-key-status.valid");
  await page.click("#complete-model-setup");
  await page.waitForSelector("#settings-sheet", { state: "detached" });
  await page.click("#blank-start-new");
  await page.fill("#composer-input", "Explain the attention mechanism");
  await page.click("#composer-primary");
  await page.waitForSelector(".card .doc-content[data-node-id] .loading");
  const rootIdWhileLoading = await page.getAttribute(".card .doc-content[data-node-id]", "data-node-id");
  assert.equal(await page.locator(".card").count(), 1, "the first answer should begin in the real root node");
  assert.match(await page.locator(".card .loading-status").innerText(), /Thinking/, "the root should use the regular pending-node loading state");
  assert.equal(await page.locator("#composer-modal").isVisible(), false, "the composer should close before the root begins streaming");
  assert(!/creating (?:the )?(?:root|first)|creating your starting point/i.test(await page.locator("body").innerText()), "root creation status copy should be absent");
  await waitForCanvasText(page, "Attention compares tokens");
  await page.waitForTimeout(1200); // view-state debounce + IndexedDB save debounce
  const hole = await page.evaluate(async () => window.__rabbitholeTest.readStoredHole());
  assert.equal(hole.root_id, rootIdWhileLoading, "the loading node should remain the root after streaming completes");
  assert.equal(hole.title, "Attention mechanism");
  assert.equal(!!hole.view_state?.view, false, "composer-created hole must not persist a camera before user interaction");
  assert.equal(await page.locator(".rail-thumb").count(), 0, "rail should not spend space on map previews");
  assert.equal(await page.locator(".rail-footer").count(), 0, "rail should contain only saved Documents");
  assert.equal(await page.locator(".rail-wordmark, .rail-count, [data-copy-agent]").count(), 0, "rail should omit redundant branding, counts, and agent setup");
  assert(!/\bnode(s)?\b/i.test(await page.locator("#web-rail").innerText()), "rail metadata should not show node counts");
  assert.equal(await page.locator(".rail-current-dot, .rail-meta").count(), 0, "rows should not spend title space on status ornaments or timestamps");
  assert.match(await page.getAttribute(".rail-row.current .rail-open", "title"), /^Updated /, "updated time should remain available on hover");
  const railPadding = await page.locator(".rail-list").evaluate((list) => {
    const styles = getComputedStyle(list);
    return { top: styles.paddingTop, bottom: styles.paddingBottom };
  });
  assert.equal(railPadding.top, railPadding.bottom, "sidebar content should have balanced top and bottom breathing room");
  assert.equal(railPadding.top, "12px", "sidebar content should not crowd the top edge");
  const railDetailGeometry = await page.evaluate(() => {
    const toolbar = document.getElementById("tb-tools").getBoundingClientRect();
    const rail = document.getElementById("web-rail").getBoundingClientRect();
    const button = document.querySelector(".rail-row.current .rail-open");
    const title = button.querySelector(".rail-title");
    const actions = document.querySelector(".rail-row.current .rail-actions");
    const icon = actions.querySelector(".rail-icon");
    const buttonRect = button.getBoundingClientRect();
    const titleRect = title.getBoundingClientRect();
    const buttonStyles = getComputedStyle(button);
    const actionStyles = getComputedStyle(actions);
    const iconStyles = getComputedStyle(icon);
    return {
      toolbarGap: rail.top - toolbar.bottom,
      bottomGap: innerHeight - rail.bottom,
      textTopGap: titleRect.top - buttonRect.top,
      textBottomGap: buttonRect.bottom - titleRect.bottom,
      paddingTop: buttonStyles.paddingTop,
      paddingBottom: buttonStyles.paddingBottom,
      actionBackground: actionStyles.backgroundImage,
      iconBackground: iconStyles.backgroundColor,
    };
  });
  assert(Math.abs(railDetailGeometry.toolbarGap - railDetailGeometry.bottomGap) <= 1, "sidebar should use one outer gap above and below");
  assert.equal(railDetailGeometry.paddingTop, "8px");
  assert.equal(railDetailGeometry.paddingBottom, "8px", "row should consume the shared row-padding token symmetrically");
  assert(Math.abs(railDetailGeometry.textTopGap - railDetailGeometry.textBottomGap) <= 1, "row label should sit optically centered");
  assert.match(railDetailGeometry.actionBackground, /linear-gradient/, "overlaid row actions should fade title text cleanly beneath them");
  assert.equal(railDetailGeometry.iconBackground, "rgba(0, 0, 0, 0)", "row icons should remain unboxed");
  const railGeometry = await page.locator("#web-rail").evaluate((rail) => {
    const rect = rail.getBoundingClientRect();
    return {
      height: rect.height,
      bottomGap: window.innerHeight - rect.bottom,
      width: rect.width,
    };
  });
  assert(railGeometry.height > 300, `open rail should read as a full-height sidebar, got ${railGeometry.height}px`);
  assert.equal(Math.round(railGeometry.bottomGap), 14, "sidebar should stay anchored to the bottom canvas edge");
  assert(railGeometry.width <= 226, `sidebar should remain compact, got ${railGeometry.width}px`);
  await page.keyboard.press("s");
  await page.waitForSelector("#web-rail.open");
  const railFocusTreatment = await page.evaluate(() => {
    const rail = document.getElementById("web-rail");
    return { focused: document.activeElement === rail, outline: getComputedStyle(rail).outlineStyle };
  });
  assert.equal(railFocusTreatment.focused, true, "keyboard-opened rail should hold focus so keys flow into its rows");
  assert.equal(railFocusTreatment.outline, "none", "keyboard-opened rail must use container emphasis, not a focus ring around the panel");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#web-rail:not(.open)", { state: "attached" });
  assert.equal(
    await page.evaluate(() => document.body.classList.contains("mode-canvas")),
    true,
    "Escape with the rail focused must close only the rail, never disturb the canvas"
  );
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("rh-web-api-keys") || "{}").openrouter), MOCK_KEY, "remembered key should stay in this browser's provider-key map");
  await page.click('.card-btn[aria-label="Collapse card"]');
  assert.equal(await page.locator(".card").first().evaluate((node) => node.classList.contains("collapsed")), true, "real UI mutation should collapse the document immediately");
  const mutationSnapshot = JSON.parse(extractSnapshotPayload(await page.evaluate(() => window.__rabbitholeTest.exportSnapshot())));
  assert.equal(mutationSnapshot.hole.nodes.find((node) => node.id === rootIdWhileLoading)?.collapsed, true,
    `immediate snapshot export must flush the canonical document mutation (root=${rootIdWhileLoading}, nodes=${JSON.stringify(mutationSnapshot.hole.nodes)})`);
  assert.equal(await page.locator(".card.collapsed .card-font-btn").count(), 0, "collapsed cards should keep text size in the shared menu, not inline controls");
  const mutationPortable = await page.evaluate(() => window.__rabbitholeTest.exportPortable());
  assert.equal(mutationPortable.hole.nodes.find((node) => node.id === rootIdWhileLoading)?.font_scale, 1,
    "an unchanged card should preserve its default per-node font scale");
  const persistedViewBeforeLiveChange = await page.evaluate(async () => (await window.__rabbitholeTest.readStoredHole()).view_state);
  await page.dblclick(`.card[data-id="${rootIdWhileLoading}"] .card-head`);
  await page.waitForFunction(() => !document.body.classList.contains("mode-canvas"));
  const snapshotHtml = await page.evaluate(() => window.__rabbitholeTest.exportSnapshot());
  const liveViewSnapshot = JSON.parse(extractSnapshotPayload(snapshotHtml));
  assert.equal(liveViewSnapshot.hole.view_state.mode, "reader", `snapshot must capture the live view at export time (persistedBefore=${JSON.stringify(persistedViewBeforeLiveChange)}, exported=${JSON.stringify(liveViewSnapshot.hole.view_state)})`);
  assert.notDeepEqual(liveViewSnapshot.hole.view_state, persistedViewBeforeLiveChange, `live snapshot view must not reuse the previously persisted view (persistedBefore=${JSON.stringify(persistedViewBeforeLiveChange)}, exported=${JSON.stringify(liveViewSnapshot.hole.view_state)})`);
  assert(!snapshotHtml.includes(MOCK_KEY), "snapshot export must not contain provider key");
  const payloadMatches = [...snapshotHtml.matchAll(/<script type="application\/vnd\.rabbithole\+json" id="rabbithole-portable">([\s\S]*?)<\/script>/g)];
  assert.equal(payloadMatches.length, 1, "snapshot HTML should contain exactly one self-identifying inert portable payload");
  assert.equal(extractSnapshotPayload(snapshotHtml), payloadMatches[0][1], "real snapshot payload extraction should match the shipped extractor");
  const snapshotProjection = JSON.parse(payloadMatches[0][1]);
  const portableProjection = await page.evaluate(() => window.__rabbitholeTest.exportPortable());
  const referencedAssets = new Set(portableProjection.hole.nodes.flatMap((node) =>
    [...String(node.markdown || "").matchAll(/\basset:([a-z0-9][a-z0-9_-]*\.[a-z0-9]+)/gi)].map((match) => match[1])
  ));
  const normalizedPortable = structuredClone(portableProjection);
  normalizedPortable.hole.view_state = snapshotProjection.hole.view_state;
  normalizedPortable.hole.updated_at = snapshotProjection.hole.updated_at;
  for (const node of normalizedPortable.hole.nodes) node.extensions = {};
  normalizedPortable.assets = Object.fromEntries(Object.entries(normalizedPortable.assets).filter(([name]) => referencedAssets.has(name)));
  assert.deepEqual(
    snapshotProjection,
    normalizedPortable,
    "snapshot payload should equal buildRabbitholeExport modulo live view_state, referenced-only assets, and the documented extension-bag stripping normalization"
  );
  assert.equal(snapshotProjection.hole.created_at, portableProjection.hole.created_at, "hole timestamps must survive the portable snapshot projection");
  assert.deepEqual(
    snapshotProjection.hole.nodes.map((node) => node.created_at),
    portableProjection.hole.nodes.map((node) => node.created_at),
    "canonical node timestamps must survive snapshot projection"
  );
  assert(!snapshotHtml.includes("var hydration = {"), "new snapshots must not execute an embedded document hydration object");
  assert.match(snapshotHtml, /startPortableSnapshot\(JSON\.parse\(payload\.textContent\)\)/, "bootstrap should derive hydration from inert DOM text");
  const rawJson = JSON.stringify(hole);
  assert(!rawJson.includes(MOCK_KEY), "IndexedDB hole record must not contain provider key");
  await page.evaluate(() => document.getElementById("reader-restore").click());
  await page.waitForFunction(() => !document.body.classList.contains("mode-flight"));
  await page.waitForFunction(() => document.body.classList.contains("mode-canvas"));
  await page.click("#t-settings");
  await page.waitForSelector("#settings-sheet");
  await page.waitForFunction(() => {
    const sheet = document.getElementById("settings-sheet");
    return sheet && !sheet.getAnimations({ subtree: true }).some((animation) => animation.playState === "running");
  }, null, { timeout: 5000 });
  const appearanceHeight = await page.locator("#settings-sheet").evaluate((sheet) => Math.round(sheet.getBoundingClientRect().height));
  await page.click('[data-settings-section="model"]');
  await page.waitForSelector("#settings-panel");
  assert.equal(await page.locator("#settings-sheet").evaluate((sheet) => Math.round(sheet.getBoundingClientRect().height)), appearanceHeight, "every section must render inside the same fixed sheet silhouette");
  assert.equal(await page.locator("#save-settings, #web-settings-close").count(), 0, "settings should apply live without save or close buttons");
  assert.equal(await page.locator("#settings-panel > :first-child").getAttribute("class"), "provider-list", "provider should be the first settings decision, bare on the pane");
  assert.deepEqual(await page.locator(".provider-list").evaluate((list) => {
    const styles = getComputedStyle(list);
    return { border: styles.borderTopWidth, background: styles.backgroundColor };
  }), { border: "0px", background: "rgba(0, 0, 0, 0)" }, "the provider list must blend into the sheet, not ride in its own box");
  assert.deepEqual(await page.locator(".provider-row .provider-copy strong").allTextContents(), ["OpenRouter", "Custom endpoint"]);
  assert.equal(await page.getAttribute(".provider-list", "role"), "radiogroup", "one exclusive choice, expressed as one radiogroup");
  assert.equal(await page.getAttribute('[data-provider="openrouter"]', "aria-checked"), "true");
  await page.click('[data-provider="custom_endpoint"]');
  assert.equal(await page.inputValue("#api-key"), "");
  await page.click('[data-provider="openrouter"]');
  assert.equal(await page.inputValue("#api-key"), MOCK_KEY, "returning to a provider should restore only that provider's local key");
  await page.click("#model-select");
  await page.waitForSelector(`.model-option[data-value='${MOCK_MODEL}'] .model-chip`);
  await page.fill("#model-select-input", "gpt");
  assert.equal(
    await page.locator(".model-option[data-value='openai/gpt-5'] .model-option-price").innerText(),
    "$1.25 · $10",
    "picker rows should show per-million pricing from the catalog",
  );
  await page.fill("#model-select-input", "auto router");
  assert.equal(await page.locator(".model-option[data-value='openrouter/auto'] .model-option-price").innerText(), "Varies", "router pricing should explain that the routed model determines cost");
  await page.fill("#model-select-input", "gpt");
  await page.click(".model-option[data-value='openai/gpt-5']");
  await page.waitForSelector("#model-select-listbox", { state: "detached" });
  assert.equal(await page.locator("#model-select-name").innerText(), "GPT-5");
  const pickedSettings = await page.evaluate(() => JSON.parse(localStorage.getItem("rh-web-settings") || "{}"));
  assert.equal(pickedSettings.model, "openai/gpt-5", "model pick should apply instantly, no save button");
  assert.equal(pickedSettings.model, "openai/gpt-5", "one model choice should drive authoring too");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#settings-sheet", { state: "detached" });
  assert.equal(await page.locator("#settings-sheet").count(), 0, "Escape must remove the settings surface from the DOM");
  assert.equal(await page.getAttribute("#t-settings", "aria-expanded"), "false", "settings trigger must expose the closed state");
  assert.equal(await page.getAttribute("#t-settings", "aria-controls"), null, "closed settings must not reference a dead surface");
  assert.equal(await page.evaluate(() => document.activeElement?.id), "t-settings", "settings Escape should restore its trigger after the Select child closes first");
  assert.equal(await page.evaluate(() => document.body.classList.contains("mode-canvas")), true, "nested Escapes must not reach the canvas shortcut");
  await context.close();
  const sessionContext = await browser.newContext();
  const sessionPage = await sessionContext.newPage();
  await routeProvider(sessionPage, {
    keyStatus: () => 200,
    streams: [["# Session key\n\nThis root verifies session-only storage."]],
  });
  await sessionPage.goto(baseUrl, { waitUntil: "networkidle" });
  await sessionPage.click("#blank-start-setup");
  await sessionPage.locator("#session-only").setChecked(false, { force: true });
  await sessionPage.fill("#api-key", MOCK_KEY);
  await sessionPage.waitForSelector("#api-key-status.valid");
  await sessionPage.click("#complete-model-setup");
  await sessionPage.waitForSelector("#settings-sheet", { state: "detached" });
  await sessionPage.click("#blank-start-new");
  await sessionPage.fill("#composer-input", "Check session-only storage");
  await sessionPage.click("#composer-primary");
  await waitForCanvasText(sessionPage, "This root verifies session-only storage");
  assert.equal(await sessionPage.evaluate(() => JSON.parse(localStorage.getItem("rh-web-api-keys") || "{}").openrouter), undefined, "opting out of remember must keep the provider-key map clean");
  await sessionContext.close();
}
async function createDocument(page, markdown) {
  const previous = await page.evaluate(() => window.__rabbitholeTest?.currentHoleId?.() || "");
  await page.evaluate((value) => window.__rabbitholeTest.createDocument(value), markdown);
  await page.waitForFunction((oldId) => {
    const id = window.__rabbitholeTest?.currentHoleId?.();
    return id && id !== oldId;
  }, previous);
  await page.waitForSelector(".card .doc-content[data-node-id]");
  return page.evaluate(() => window.__rabbitholeTest.currentHoleId());
}
async function createPastedDocument(page, markdown) {
  const previous = await page.evaluate(() => window.__rabbitholeTest?.currentHoleId?.() || "");
  await page.click("#blank-start-new");
  await page.fill("#composer-input", markdown);
  await page.click("#composer-primary");
  await page.waitForFunction((oldId) => {
    const id = window.__rabbitholeTest?.currentHoleId?.();
    return id && id !== oldId;
  }, previous);
  await page.waitForSelector(".card .doc-content[data-node-id]");
  return page.evaluate(() => window.__rabbitholeTest.currentHoleId());
}
async function ensureRailOpen(page) {
  if (await page.getAttribute("#t-rail", "aria-expanded") !== "true") {
    await page.click("#t-rail");
  }
  await page.waitForSelector("#web-rail.open");
}
async function waitForCanvasText(page, text) {
  await page.locator(".card", { hasText: text }).first().waitFor();
}
async function selectText(page, needle) {
  await page.evaluate((text) => {
    const root = document.querySelector(".card .doc-content[data-node-id]");
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const idx = node.nodeValue.indexOf(text);
      if (idx === -1) continue;
      const range = document.createRange();
      range.setStart(node, idx);
      range.setEnd(node, idx + text.length);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, clientX: 120, clientY: 160 }));
      return;
    }
    throw new Error(`Text not found: ${text}`);
  }, needle);
}

/** @protects card follow-up composer reveal capability contracts. */
import assert from "node:assert/strict";
import { buildHole, importHoles } from "../support/knowledge-fixtures.mjs";
import { routeProvider, seedConfiguredOpenRouter } from "../support/provider-mock.mjs";
import { bootWebApp } from "../support/web-app-harness.mjs";

const app = await bootWebApp();
const { browser, baseUrl } = app;

try {
  await verifyComposerReveal();
  await verifyComposerRevealReducedMotion();
  await verifyComposerRevealVisualViewportAndRotation();
  await verifyStandaloneNoteReveal();
  console.log("card composer reveal verification passed");
} finally {
  await app.close();
}

async function waitStable(page) {
  await page.evaluate(async () => {
    await window.__rabbitholeTest.waitForCanvasViewSettled();
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    await Promise.allSettled(
      document
        .getAnimations()
        .filter((a) => a.effect?.getTiming().iterations !== Infinity)
        .map((a) => a.finished),
    );
  });
}

async function readMetrics(page) {
  return page.locator(".card.root").evaluate((card) => {
    const inner = card.querySelector(".nc-inner");
    const ta = inner.querySelector("textarea");
    const buttons = [...inner.querySelectorAll("button")].filter((b) => b.getClientRects().length);
    const rect = inner.getBoundingClientRect();
    const taRect = ta.getBoundingClientRect();
    const view = window.__rabbitholeTest?.getCanvasState?.() ?? null;
    const world = document.getElementById("world")?.style.transform ?? "";
    return {
      vh: window.innerHeight,
      drawerBottom: Math.round(rect.bottom),
      drawerOverflow: Math.round(rect.bottom - window.innerHeight),
      inputBottom: Math.round(taRect.bottom),
      inputHeight: Math.round(taRect.height),
      inputStyleHeight: ta.style.height,
      inputOverflowY: ta.style.overflowY,
      buttonOverflows: buttons.map((b) => Math.round(b.getBoundingClientRect().bottom - window.innerHeight)),
      world,
      view,
    };
  });
}

async function loadTallCard(page) {
  const doc = buildHole({
    title: "Card composer reveal fixture",
    markdown:
      "## Section one\n\nSome content to keep the root card tall enough to push the follow-up drawer below the fold when opened.\n\n## Section two\n\nMore reading material so the drawer needs a minimal camera pan on open and on multiline growth.",
    branches: [
      { title: "First branch", question: "Why?", markdown: "Short answer." },
      { title: "Second branch", quote: "drawer", question: "How?", markdown: "Another answer." },
    ],
  });
  doc.nodes[0].size = { w: 520, h: 595 };
  doc.nodes[2].position.y = 310;
  await importHoles(page, [doc]);
  await waitStable(page);
}

async function verifyComposerReveal() {
  const context = await browser.newContext({ locale: "zh-CN", viewport: { width: 1480, height: 915 } });
  const providerCalls = [];
  try {
    await seedConfiguredOpenRouter(context);
    const page = await context.newPage();
    await routeProvider(page, { onProviderCall: (body) => providerCalls.push(body) });
    await page.goto(baseUrl, { waitUntil: "networkidle" });
    await loadTallCard(page);

    const root = page.locator(".card.root");
    const handle = root.locator(".nc-handle");
    const area = root.locator(".nc-inner textarea");

    const beforeOpen = await readMetrics(page);
    await root.hover();
    await handle.click();
    await waitStable(page);

    const opened = await readMetrics(page);
    assert.ok(opened.drawerOverflow <= -14 && opened.drawerOverflow >= -24, `expected ~16px bottom clearance on open, got ${opened.drawerOverflow}`);
    assert.ok(opened.buttonOverflows.every((o) => o <= -14), `buttons must stay visible on open: ${JSON.stringify(opened.buttonOverflows)}`);
    assert.match(opened.world, /scale\(1\.2\)/, "reveal must not change zoom scale");
    assert.notEqual(opened.world, beforeOpen.world, "reveal should pan vertically to show the clipped drawer");

    // Same-line keystrokes must not pan again.
    await area.fill("One short line");
    await waitStable(page);
    const singleLine = await readMetrics(page);
    assert.equal(singleLine.world, opened.world, "single-line typing must not move the camera");

    // Multiline growth pans minimally to keep the drawer and buttons visible.
    await area.fill("Line 1\nLine 2\nLine 3");
    await waitStable(page);
    const multi = await readMetrics(page);
    assert.ok(multi.drawerOverflow <= -14 && multi.drawerOverflow >= -24, `expected ~16px bottom clearance on multiline, got ${multi.drawerOverflow}`);
    assert.ok(multi.buttonOverflows.every((o) => o <= -14), `buttons must stay visible on multiline: ${JSON.stringify(multi.buttonOverflows)}`);

    // Text past the 90px cap scrolls inside the textarea instead of growing endlessly.
    await area.fill("1\n2\n3\n4\n5\n6\n7\n8");
    await waitStable(page);
    const capped = await readMetrics(page);
    assert.equal(capped.inputOverflowY, "auto", "textarea past 90px must switch to internal scroll");
    assert.equal(capped.inputStyleHeight, "90px", "textarea style height must stay capped at 90px");
    assert.ok(capped.drawerOverflow <= -14, `drawer must remain visible when capped, got ${capped.drawerOverflow}`);

    // Manual pan after open disables auto-reveal so typing never grabs the viewport back.
    await page.mouse.move(1400, 820);
    await page.mouse.down();
    await page.mouse.move(1400, 620, { steps: 6 });
    await page.mouse.up();
    await waitStable(page);
    const afterPan = await readMetrics(page);
    await area.fill("A\nB\nC\nD");
    await waitStable(page);
    const afterType = await readMetrics(page);
    assert.equal(afterType.world, afterPan.world, "typing after manual pan must not yank the camera");

    // Close and immediately reopen: no stale task or error.
    await page.keyboard.press("Escape");
    await root.hover();
    await handle.click();
    await page.keyboard.press("Escape");
    await root.hover();
    await handle.click();
    await waitStable(page);
    const reopened = await readMetrics(page);
    assert.ok(reopened.drawerOverflow <= -14, `reopened drawer must be visible, got ${reopened.drawerOverflow}`);

    assert.equal(providerCalls.length, 0, "composer reveal must never trigger provider requests");
  } finally {
    await context.close();
  }
}

async function verifyComposerRevealReducedMotion() {
  const context = await browser.newContext({
    locale: "zh-CN",
    viewport: { width: 1480, height: 915 },
    reducedMotion: "reduce",
  });
  try {
    await seedConfiguredOpenRouter(context);
    const page = await context.newPage();
    await routeProvider(page);
    await page.goto(baseUrl, { waitUntil: "networkidle" });
    await loadTallCard(page);

    const root = page.locator(".card.root");
    await root.hover();
    await root.locator(".nc-handle").click();
    await waitStable(page);
    const opened = await readMetrics(page);
    assert.ok(opened.drawerOverflow <= -14 && opened.drawerOverflow >= -24, `reduced-motion open clearance expected ~16px, got ${opened.drawerOverflow}`);
  } finally {
    await context.close();
  }
}

async function verifyComposerRevealVisualViewportAndRotation() {
  const context = await browser.newContext({
    locale: "zh-CN",
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const providerCalls = [];
  try {
    await seedConfiguredOpenRouter(context);
    const page = await context.newPage();
    await routeProvider(page, { onProviderCall: (body) => providerCalls.push(body) });
    await page.goto(baseUrl, { waitUntil: "networkidle" });

    const doc = buildHole({
      title: "Mobile composer reveal fixture",
      markdown: "## Section one\n\nLong enough text for a tall card on a mobile viewport.\n\n## Section two\n\nMore text.",
      branches: [{ title: "Branch B", question: "Second?", markdown: "Second card body." }],
    });
    doc.nodes[0].size = { w: 360, h: 520 };
    doc.nodes[1].position = { x: 420, y: 260 };
    await importHoles(page, [doc]);
    await waitStable(page);

    await installMockVisualViewport(page);

    const cardA = page.locator(".card.root");
    const taA = cardA.locator(".nc-inner textarea");
    await cardA.locator(".nc-handle").click();
    await taA.fill("Draft in card A");
    await waitStable(page);

    // 1. visualViewport height shrink (simulated soft keyboard)
    await setMockVV(page, { height: 534, offsetTop: 0 });
    await waitStable(page);
    const bottomAfterKb = await cardA.locator(".nc-inner").evaluate((el) => Math.round(el.getBoundingClientRect().bottom));
    assert.ok(bottomAfterKb <= 534 - 14 && bottomAfterKb >= 534 - 24, `expected ~16px above simulated vv bottom 534, got ${bottomAfterKb}`);

    // 2. Non-zero visualViewport offsetTop + height (tighter than 534 so missing offsetTop or over-pan fails)
    await setMockVV(page, { height: 430, offsetTop: 40 }); // bottom = 470
    await waitStable(page);
    const bottomAfterOffset = await cardA.locator(".nc-inner").evaluate((el) => Math.round(el.getBoundingClientRect().bottom));
    assert.ok(
      bottomAfterOffset <= 470 - 14 && bottomAfterOffset >= 470 - 24,
      `expected ~16px above offsetTop+height=470 (ignoring offsetTop would hit ~414), got ${bottomAfterOffset}`,
    );

    // 3. Switch focus: A keeps draft -> open B -> re-focus A -> resize reveals A (not B)
    const cardB = page.locator(".card").nth(1);
    await cardB.locator(".nc-handle").click();
    await waitStable(page);
    await taA.focus();
    await setMockVV(page, { height: 420, offsetTop: 0 });
    await waitStable(page);
    const bottomAAfterRefocus = await cardA.locator(".nc-inner").evaluate((el) => Math.round(el.getBoundingClientRect().bottom));
    assert.ok(bottomAAfterRefocus <= 420 - 14, `refocused card A must reveal above 420, got ${bottomAAfterRefocus}`);
    assert.equal(await taA.inputValue(), "Draft in card A", "draft in A must remain intact");

    // 4. Restore keyboard and rotate portrait -> landscape -> portrait
    await setMockVV(page, { height: null, offsetTop: 0 });
    const worldBeforeLand = await page.locator("#world").evaluate((el) => el.style.transform);
    await page.setViewportSize({ width: 844, height: 390 });
    await waitStable(page);
    const landBottom = await cardA.locator(".nc-inner").evaluate((el) => Math.round(el.getBoundingClientRect().bottom));
    const worldAfterLand = await page.locator("#world").evaluate((el) => el.style.transform);
    assert.notEqual(worldAfterLand, worldBeforeLand, "landscape rotation must actually trigger reveal pan");
    assert.ok(landBottom <= 390 - 14 && landBottom >= 390 - 24, `expected ~16px above landscape 390, got ${landBottom}`);
    assert.equal(await taA.inputValue(), "Draft in card A", "draft must survive rotation");

    assert.equal(providerCalls.length, 0, "visualViewport/rotation reveal must never trigger provider requests");
  } finally {
    await context.close();
  }
}

/** @param {import("playwright").Page} page */
async function installMockVisualViewport(page) {
  await page.evaluate(() => {
    const real = window.visualViewport;
    /** @type {{ width: number | null, height: number | null, offsetLeft: number, offsetTop: number }} */
    const state = { width: null, height: null, offsetLeft: 0, offsetTop: 0 };
    const target = new EventTarget();
    const proxy = Object.defineProperties(target, {
      width: { get: () => state.width ?? (real ? real.width : window.innerWidth) },
      height: { get: () => state.height ?? (real ? real.height : window.innerHeight) },
      offsetLeft: { get: () => state.offsetLeft },
      offsetTop: { get: () => state.offsetTop },
      scale: { get: () => 1 },
    });
    Object.defineProperty(window, "visualViewport", { configurable: true, get: () => proxy });
    /** @param {{ width?: number | null, height?: number | null, offsetLeft?: number, offsetTop?: number, event?: "resize" | "scroll" }} next */
    Reflect.set(window, "__setMockVV", (next) => {
      if ("width" in next) state.width = next.width ?? null;
      if ("height" in next) state.height = next.height ?? null;
      if ("offsetLeft" in next) state.offsetLeft = next.offsetLeft ?? 0;
      if ("offsetTop" in next) state.offsetTop = next.offsetTop ?? 0;
      target.dispatchEvent(new Event(next.event || "resize"));
    });
  });
}

/**
 * @param {import("playwright").Page} page
 * @param {{ width?: number | null, height?: number | null, offsetLeft?: number, offsetTop?: number, event?: "resize" | "scroll" }} next
 */
async function setMockVV(page, next) {
  await page.evaluate((patch) => {
    const fn = Reflect.get(window, "__setMockVV");
    if (typeof fn === "function") fn(patch);
  }, next);
}

async function verifyStandaloneNoteReveal() {
  // 1. 390x844 portrait: keyboard shrink, tightened offsetTop, vv scroll, multiline, wheel pan, blur-save, tap-save, Esc
  const context = await browser.newContext({
    locale: "zh-CN",
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const providerCalls = [];
  try {
    await seedConfiguredOpenRouter(context);
    const page = await context.newPage();
    await routeProvider(page, { onProviderCall: (body) => providerCalls.push(body) });
    await page.goto(baseUrl, { waitUntil: "networkidle" });
    await importHoles(page, [buildHole({ title: "Standalone note fixture", markdown: "Sample body." })]);
    await waitStable(page);
    await installMockVisualViewport(page);

    const readBottom = () =>
      page.locator(".card-note.note-draft .nc-inner").evaluate((el) => Math.round(el.getBoundingClientRect().bottom));

    await page.mouse.dblclick(195, 620);
    await waitStable(page);
    await page.keyboard.type("Standalone note draft");
    await setMockVV(page, { height: 534, offsetTop: 0, event: "resize" });
    await waitStable(page);
    const afterKb = await readBottom();
    assert.ok(afterKb <= 534 - 14 && afterKb >= 534 - 24, `expected ~16px above 534, got ${afterKb}`);

    // Multiline growth overflows 534 and pans minimally to keep footer ~16px above visible bottom.
    const ta = page.locator(".card-note.note-draft textarea");
    await ta.fill("L1\nL2\nL3\nL4\nL5");
    await waitStable(page);
    const afterMulti = await readBottom();
    assert.ok(afterMulti <= 534 - 14 && afterMulti >= 534 - 24, `expected ~16px above 534 on multiline, got ${afterMulti}`);

    // Tighter offsetTop + height = 430 + 40 = 470 (ignoring offsetTop would aim for ~414 and fail lower bound).
    await setMockVV(page, { height: 430, offsetTop: 40, event: "resize" });
    await waitStable(page);
    const afterOffset = await readBottom();
    assert.ok(afterOffset <= 470 - 14 && afterOffset >= 470 - 24, `expected ~16px above 470, got ${afterOffset}`);

    // visualViewport scroll event with offsetTop = 20, height = 410 => bottom = 430.
    await setMockVV(page, { height: 410, offsetTop: 20, event: "scroll" });
    await waitStable(page);
    const afterScroll = await readBottom();
    assert.ok(afterScroll <= 430 - 14 && afterScroll >= 430 - 24, `expected ~16px above 430 on vv scroll, got ${afterScroll}`);

    // Manual wheel pan keeps editor focused; subsequent typing must not pull camera back.
    await page.mouse.move(370, 200);
    await page.mouse.wheel(0, -120);
    await waitStable(page);
    const worldAfterPan = await page.locator("#world").evaluate((el) => el.style.transform);
    await page.keyboard.type("\nL6");
    await waitStable(page);
    const worldAfterType = await page.locator("#world").evaluate((el) => el.style.transform);
    assert.equal(worldAfterType, worldAfterPan, "typing after manual pan must not yank standalone note");

    // Blur saves existing draft as a note card.
    await page.mouse.click(370, 200);
    await waitStable(page);
    assert.equal(await page.locator(".card-note.note-draft").count(), 0, "blur should settle draft note");
    assert.equal(await page.locator(".card-note").count(), 1, "blur should save non-empty standalone note");

    // Actual touch tap on Note button saves without model call.
    await page.mouse.dblclick(300, 740);
    await waitStable(page);
    await page.keyboard.type("Tap save note");
    await page.locator('.card-note.note-draft button[data-commit="note"]').tap();
    await waitStable(page);
    assert.equal(await page.locator(".card-note.note-draft").count(), 0, "tap Note should settle draft");
    assert.equal(await page.locator(".card-note").count(), 2, "tap Note should create saved note card");

    // Escape discards an empty standalone note cleanly.
    await page.mouse.dblclick(60, 780);
    await waitStable(page);
    await page.keyboard.press("Escape");
    await waitStable(page);
    assert.equal(await page.locator(".card-note").count(), 2, "Escape should discard empty standalone note");

    assert.equal(providerCalls.length, 0, "standalone note reveal/save must never trigger provider requests");
  } finally {
    await context.close();
  }

  // 2. 844x390 landscape: must actually trigger BOTH X and Y pan and keep full card + buttons inside visible bounds.
  const landCtx = await browser.newContext({
    locale: "zh-CN",
    viewport: { width: 844, height: 390 },
    isMobile: true,
    hasTouch: true,
  });
  try {
    await seedConfiguredOpenRouter(landCtx);
    const page = await landCtx.newPage();
    await routeProvider(page);
    await page.goto(baseUrl, { waitUntil: "networkidle" });
    await importHoles(page, [buildHole({ title: "Landscape note fixture", markdown: "Sample." })]);
    await waitStable(page);
    await installMockVisualViewport(page);

    const readBox = () =>
      page.locator(".card-note.note-draft").evaluate((el) => {
        const r = el.getBoundingClientRect();
        const ta = el.querySelector("textarea").getBoundingClientRect();
        const world = document.getElementById("world").style.transform;
        const m = world.match(/translate\(([-\d.]+)px,\s*([-\d.]+)px\)/);
        const btns = [...el.querySelectorAll("button")]
          .filter((b) => b.getClientRects().length)
          .map((b) => {
            const br = b.getBoundingClientRect();
            return { left: br.left, right: br.right, bottom: br.bottom };
          });
        return {
          left: Math.round(r.left),
          right: Math.round(r.right),
          bottom: Math.round(r.bottom),
          taLeft: Math.round(ta.left),
          taRight: Math.round(ta.right),
          tx: m ? Number(m[1]) : 0,
          ty: m ? Number(m[2]) : 0,
          btns,
        };
      });

    const worldBeforeDbl = await page.locator("#world").evaluate((el) => {
      const m = el.style.transform.match(/translate\(([-\d.]+)px,\s*([-\d.]+)px\)/);
      return { tx: m ? Number(m[1]) : 0, ty: m ? Number(m[2]) : 0 };
    });
    await page.mouse.dblclick(700, 320);
    await waitStable(page);
    await page.keyboard.type("Landscape note");
    const before = await readBox();
    await setMockVV(page, { width: 844, height: 250, offsetLeft: 0, offsetTop: 0, event: "resize" });
    await waitStable(page);
    const afterRight = await readBox();
    assert.notEqual(afterRight.tx, worldBeforeDbl.tx, "landscape right-edge note must actually pan horizontally on focus");
    assert.notEqual(afterRight.ty, before.ty, "landscape right-edge note must actually pan vertically on keyboard resize");
    assert.ok(afterRight.right <= 844 - 14 && afterRight.right >= 844 - 24, `expected ~16px right clearance, got ${afterRight.right}`);
    assert.ok(afterRight.bottom <= 250 - 14 && afterRight.bottom >= 250 - 24, `expected ~16px bottom clearance, got ${afterRight.bottom}`);
    assert.ok(afterRight.btns.every((b) => b.left >= 14 && b.right <= 844 - 14 && b.bottom <= 250 - 14), "all buttons must stay inside landscape viewport");

    // Non-zero offsetLeft=40, width=764 => [40, 804], bottom=250.
    await setMockVV(page, { width: 764, height: 250, offsetLeft: 40, offsetTop: 0, event: "resize" });
    await waitStable(page);
    const afterOffsetR = await readBox();
    assert.ok(afterOffsetR.right <= 804 - 14 && afterOffsetR.right >= 804 - 24, `expected ~16px from vv right 804, got ${afterOffsetR.right}`);

    // Left-edge clip with offsetLeft=40, width=764 => [40, 804]: create fresh note at x=12 so it pans right to ~56.
    await page.mouse.click(400, 120);
    await waitStable(page);
    const worldBeforeLeft = await page.locator("#world").evaluate((el) => {
      const m = el.style.transform.match(/translate\(([-\d.]+)px,\s*([-\d.]+)px\)/);
      return { tx: m ? Number(m[1]) : 0, ty: m ? Number(m[2]) : 0 };
    });
    await page.mouse.dblclick(12, 200);
    await waitStable(page);
    await page.keyboard.type("Left edge note");
    await waitStable(page);
    const afterLeft = await readBox();
    assert.ok(afterLeft.tx > worldBeforeLeft.tx, "left-clipped note must pan right to reveal");
    assert.ok(afterLeft.left >= 40 + 14 && afterLeft.left <= 40 + 24, `expected ~16px from vv left 40, got ${afterLeft.left}`);
    assert.ok(afterLeft.btns.every((b) => b.left >= 40 + 14 && b.right <= 804 - 14), "all buttons must stay inside offset visualViewport");
  } finally {
    await landCtx.close();
  }
}

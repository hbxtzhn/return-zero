/** @protects one-time initial height fitting for newly created non-PDF root cards, manual resize precedence, cancel/rollback hygiene, and visitor read-only boundaries. */
import assert from "node:assert/strict";
import http from "node:http";
import { chromium } from "playwright";
import { makeNode, projectNode } from "../../src/core/hole/node.js";
import { toPersistedHole, parsePersistedHole } from "../../src/core/schema.js";
import { createHoleFromMarkdown, createPendingHoleFromQuestion } from "../../src/web/transport/direct-host-runtime.js";
import { createWhimsicalHoleId } from "../../src/web/hole-id.js";
import { buildCanvasHtml } from "../../src/node/mcp/http/page.js";
import { TEST_ADMIN_KEY, startMockUpstream, startServerHost } from "../support/server-host.mjs";
import { bootWebApp } from "../support/web-app-harness.mjs";
import { routeProvider, seedConfiguredOpenRouter } from "../support/provider-mock.mjs";
import { importHoles } from "../support/knowledge-fixtures.mjs";

const SHORT_MD = "这是一篇九字短文。";
const MEDIUM_MD =
  "在知识画布上，根卡的高度应当随内容量自然收放。\n\n" +
  "对于只有一两句话的短文，固定 580px 会留下大量空白，分散阅读注意力；" +
  "对于包含数段说明和要点的中等文章，卡片刚好容纳全部正文，无需多余滚动。\n\n" +
  "- 仅对新建非 PDF 根卡生效\n- 首次稳定布局后一次性定高\n- 用户手动拖拽后尺寸永久优先";
const LONG_MD = Array.from(
  { length: 12 },
  (_, i) =>
    `### 第 ${i + 1} 节\n\n当根卡包含较长的正文内容时，高度上限保持 580px，超出部分在卡片内部滚动。`,
).join("\n\n");

async function waitUntil(fn, { timeoutMs = 4000, intervalMs = 25, label = "condition" } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function openMcpCanvas(browser, hydration, { hidden = false, waitSettled = true } = {}) {
  const html = await buildCanvasHtml(hydration);
  const posted = [];
  /** @type {Set<import("node:http").ServerResponse>} */
  const sseClients = new Set();
  const server = http.createServer((req, res) => {
    if (req.url === "/") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(html);
      return;
    }
    if (req.url?.startsWith("/sse")) {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
      res.write(": ok\n\n");
      sseClients.add(res);
      req.on("close", () => sseClients.delete(res));
      return;
    }
    if (req.url === "/events" && req.method === "POST") {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        try {
          posted.push(JSON.parse(body));
        } catch {}
        res.writeHead(200, { "content-type": "application/json" });
        res.end('{"ok":true}');
      });
      return;
    }
    res.writeHead(204);
    res.end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", () => r(undefined)));
  const context = await browser.newContext({ viewport: { width: 960, height: 800 } });
  const page = await context.newPage();
  if (hidden) {
    await page.addInitScript(() => {
      let hiddenVal = true;
      Object.defineProperty(document, "hidden", { configurable: true, get: () => hiddenVal });
      window.__setDocHidden = (v) => {
        hiddenVal = v;
        document.dispatchEvent(new Event("visibilitychange"));
      };
    });
  }
  const close = async () => {
    for (const res of sseClients) {
      try { res.end(); } catch {}
    }
    sseClients.clear();
    await context.close().catch(() => {});
    server.closeAllConnections?.();
    await new Promise((r) => server.close(() => r(undefined)));
  };
  try {
    await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: "domcontentloaded" });
    await page.locator(".card.root").waitFor();
    if (waitSettled) {
      await waitUntil(
        () => posted.some((p) => p.type === "node_extensions_patch" && p.namespace === "canvas" && !("autoHeight" in (p.value || {}))),
        { timeoutMs: 2000, label: "initial settle" },
      ).catch(() => {});
    }
  } catch (err) {
    await close();
    throw err;
  }
  const emitSse = (event) => {
    const line = `data: ${JSON.stringify(event)}\n\n`;
    for (const res of sseClients) {
      try { res.write(line); } catch {}
    }
  };
  return {
    page,
    posted,
    emitSse,
    waitForEvent: (pred, label = "posted event") => waitUntil(() => posted.some(pred), { label }),
    metrics: () =>
      page.evaluate(() => {
        const card = document.querySelector(".card.root");
        const body = card?.querySelector(".card-body");
        return {
          h: Math.round(card.offsetHeight),
          w: Math.round(card.offsetWidth),
          styleH: card.style.height,
          scrollable: body.scrollHeight > body.clientHeight + 1,
        };
      }),
    close,
  };
}

function makeHydration(overrides = {}) {
  const root = makeNode({
    id: "root1",
    parent_id: null,
    title: "Test",
    markdown: SHORT_MD,
    position: { x: 0, y: 0 },
    size: null,
    status: "answered",
    read: true,
    created_at: "2026-12-19T00:00:00.000Z",
    ...overrides.node,
  });
  return {
    title: "Test",
    root_id: "root1",
    last_event_id: 0,
    agent_attached: false,
    view_state: null,
    frozen: false,
    view_only: false,
    nodes: [root],
    ...overrides.hydration,
  };
}

const errors = [];
const browser = await chromium.launch({ args: ["--lang=en-US"] });

try {
  // 1. Creation helpers produce autoHeight:true only on non-PDF roots and survive persistence.
  {
    const mdHole = createHoleFromMarkdown({ title: "Short", markdown: SHORT_MD });
    const qHole = createPendingHoleFromQuestion("What is compact height?");
    const pdfHole = createHoleFromMarkdown({ title: "PDF", markdown: "Page 1", autoHeight: false });
    assert.equal(mdHole.nodes[0].view.autoHeight, true);
    assert.equal(qHole.nodes[0].extensions.canvas.autoHeight, true);
    assert.equal(pdfHole.nodes[0].view.autoHeight, undefined);
    const persisted = toPersistedHole(mdHole);
    const reparsed = parsePersistedHole(persisted);
    assert.equal(reparsed.nodes[0].extensions.canvas.autoHeight, true);
    console.log("ok 1: creation helpers & schema round-trip");
  }

  // 2. Short/medium/long settle once; node_update arrives BEFORE canvas autoHeight clear.
  /** @type {Array<[string, string, (m: { h: number, w: number, styleH: string, scrollable: boolean }) => void]>} */
  const settleCases = [
    ["short", SHORT_MD, (m) => assert.equal(m.h, 170)],
    ["medium", MEDIUM_MD, (m) => assert.ok(m.h > 200 && m.h < 340, `expected 200-340, got ${m.h}`)],
    ["long", LONG_MD, (m) => { assert.equal(m.h, 580); assert.equal(m.scrollable, true); }],
  ];
  for (const [label, md, checkFn] of settleCases) {
    const h = await openMcpCanvas(browser, makeHydration({ node: { markdown: md, view: { autoHeight: true, keep: "yes" } } }));
    try {
      const m = await h.metrics();
      checkFn(m);
      assert.equal(m.styleH, `${m.h}px`);
      const updateIdx = h.posted.findIndex((p) => p.type === "node_update");
      const patchIdx = h.posted.findIndex((p) => p.type === "node_extensions_patch" && p.namespace === "canvas");
      assert.ok(updateIdx >= 0 && patchIdx > updateIdx, `${label}: node_update must precede canvas patch (update=${updateIdx}, patch=${patchIdx})`);
      assert.equal(h.posted[updateIdx].size.h, m.h);
      assert.equal("autoHeight" in h.posted[patchIdx].value, false);
      assert.equal(h.posted[patchIdx].value.keep, "yes");
      console.log(`ok 2-${label}: settled=${m.h}px with size-before-clear ordering`);
    } finally {
      await h.close();
    }
  }

  // 3. viewOnly visitor sends zero writes and leaves autoHeight untouched.
  {
    const h = await openMcpCanvas(
      browser,
      makeHydration({ node: { view: { autoHeight: true } }, hydration: { view_only: true } }),
      { waitSettled: false },
    );
    try {
      await h.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const m = await h.metrics();
      assert.equal(m.h, 170);
      assert.equal(m.styleH, "auto");
      assert.equal(h.posted.filter((p) => p.type === "node_update" || p.type === "node_extensions_patch").length, 0, `viewOnly must not write node geometry/extensions: ${JSON.stringify(h.posted)}`);
      console.log("ok 3: viewOnly visitor renders compact with zero writes");
    } finally {
      await h.close();
    }
  }

  const nodeWrites = (h) => h.posted.filter((p) => p.type === "node_update" || p.type === "node_extensions_patch");

  // 4. Hidden -> visible triggers deferred initial settle once.
  {
    const h = await openMcpCanvas(browser, makeHydration({ node: { view: { autoHeight: true } } }), { hidden: true, waitSettled: false });
    try {
      await h.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      assert.equal(nodeWrites(h).length, 0, "hidden tab must not write node geometry/extensions");
      assert.equal((await h.metrics()).styleH, "auto");
      await h.page.evaluate(() => window.__setDocHidden(false));
      await h.waitForEvent((p) => p.type === "node_extensions_patch" && p.namespace === "canvas" && !("autoHeight" in (p.value || {})), "hidden->visible settle");
      const m = await h.metrics();
      assert.ok(m.h >= 170 && m.h <= 200 && m.styleH === `${m.h}px`, `expected compact settled height 170-200, got ${m.styleH}`);
      console.log("ok 4: hidden -> visible settles once");
    } finally {
      await h.close();
    }
  }

  // 5. Collapsed -> expanded triggers deferred initial settle once.
  {
    const h = await openMcpCanvas(browser, makeHydration({ node: { collapsed: true, view: { autoHeight: true } } }), { waitSettled: false });
    try {
      await h.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      assert.equal(nodeWrites(h).length, 0, "collapsed root must not write node geometry/extensions");
      await h.page.click(".card.root .card-collapse");
      await h.waitForEvent((p) => p.type === "node_extensions_patch" && p.namespace === "canvas" && !("autoHeight" in (p.value || {})), "collapsed->expanded settle");
      const m = await h.metrics();
      assert.ok(m.h >= 170 && m.h <= 200 && m.styleH === `${m.h}px`, `expected compact settled height 170-200, got ${m.styleH}`);
      console.log("ok 5: collapsed -> expanded settles once");
    } finally {
      await h.close();
    }
  }

  // 6. Legacy 480x580 card stays fixed with zero writes.
  {
    const h = await openMcpCanvas(browser, makeHydration({ node: { size: { w: 480, h: 580 } } }), { waitSettled: false });
    try {
      await h.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const m = await h.metrics();
      assert.equal(m.h, 580);
      assert.equal(m.styleH, "580px");
      assert.equal(nodeWrites(h).length, 0);
      console.log("ok 6: legacy 480x580 unchanged, zero writes");
    } finally {
      await h.close();
    }
  }

  // 7. Resize cancel preserves unrelated updates and avoids font churn; real drag orders size before clear.
  {
    const h = await openMcpCanvas(
      browser,
      makeHydration({ node: { status: "pending", markdown: "流式短文", view: { autoHeight: true, keep: "v1" } } }),
      { waitSettled: false },
    );
    try {
      await h.page.evaluate(() => {
        const el = document.querySelector(".card.root > .card-resize");
        const r = el.getBoundingClientRect();
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 3, clientX: cx, clientY: cy }));
        el.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, button: 0, pointerId: 3, clientX: cx + 40, clientY: cy + 80 }));
        el.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true, pointerId: 3 }));
      });
      await h.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      assert.equal((await h.metrics()).styleH, "auto");
      assert.equal(nodeWrites(h).length, 0, "cancelled resize must not persist node geometry/extensions");

      const box = await h.page.locator(".card.root > .card-resize").boundingBox();
      const cx = box.x + box.width / 2;
      const cy = box.y + box.height / 2;
      await h.page.mouse.move(cx, cy);
      await h.page.mouse.down();
      await h.page.mouse.move(cx + 30, cy + 120, { steps: 5 });
      await h.page.mouse.up();
      await h.waitForEvent((p) => p.type === "node_extensions_patch" && p.namespace === "canvas" && !("autoHeight" in (p.value || {})), "manual resize commit");
      const updateIdx = h.posted.findIndex((p) => p.type === "node_update");
      const patchIdx = h.posted.findIndex((p) => p.type === "node_extensions_patch" && p.namespace === "canvas");
      assert.ok(updateIdx >= 0 && patchIdx > updateIdx, "manual resize must persist size before clearing autoHeight");
      assert.equal("autoHeight" in h.posted[patchIdx].value, false);
      assert.equal(h.posted[patchIdx].value.keep, "v1");
      console.log("ok 7: resize cancel rollback and manual commit ordering");
    } finally {
      await h.close();
    }
  }

  // 7b. Resize races with pending generation completing during hold (no move) or drag + cancel.
  for (const [label, doDrag, endEvent] of [
    ["hold-no-move", false, "pointerup"],
    ["drag-then-cancel", true, "pointercancel"],
  ]) {
    const h = await openMcpCanvas(
      browser,
      makeHydration({ node: { status: "pending", markdown: "", view: { autoHeight: true, keep: "race" } } }),
      { waitSettled: false },
    );
    try {
      await h.page.evaluate(({ doDrag }) => {
        const el = document.querySelector(".card.root > .card-resize");
        const r = el.getBoundingClientRect();
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 9, clientX: cx, clientY: cy }));
        if (doDrag) {
          el.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, button: 0, pointerId: 9, clientX: cx + 40, clientY: cy + 90 }));
        }
      }, { doDrag });
      h.emitSse({
        id: 1,
        type: "node_answered",
        node_id: "root1",
        title: "RaceDone",
        markdown: SHORT_MD,
        html: `<p>${SHORT_MD}</p>`,
      });
      await h.page.waitForFunction(() => document.querySelector(".card.root .doc-content")?.textContent?.includes("九字短文"));
      await h.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      assert.equal(nodeWrites(h).length, 0, `${label}: must not auto-settle while resize gesture is active`);
      await h.page.evaluate(({ endEvent }) => {
        const el = document.querySelector(".card.root > .card-resize");
        el.dispatchEvent(new PointerEvent(endEvent, { bubbles: true, pointerId: 9 }));
      }, { endEvent });
      await h.waitForEvent((p) => p.type === "node_extensions_patch" && p.namespace === "canvas" && !("autoHeight" in (p.value || {})), `${label} deferred settle`);
      const m = await h.metrics();
      assert.equal(m.h, 170, `${label}: expected settled compact height 170, got ${m.h}`);
      assert.equal(m.styleH, "170px", `${label}: expected fixed style.height=170px, got ${m.styleH}`);
      const updateIdx = h.posted.findIndex((p) => p.type === "node_update");
      const patchIdx = h.posted.findIndex((p) => p.type === "node_extensions_patch" && p.namespace === "canvas");
      assert.ok(updateIdx >= 0 && patchIdx > updateIdx, `${label}: node_update must precede canvas patch`);
      assert.equal(h.posted[patchIdx].value.keep, "race");
      console.log(`ok 7b-${label}: deferred settle after release/cancel (${m.h}px)`);
    } finally {
      await h.close();
    }
  }

  // 8. Real web app (IndexedDB): legacy stays 580px; new short markdown settles & survives reload.
  const app = await bootWebApp();
  try {
    const context = await app.browser.newContext({ locale: "zh-CN", viewport: { width: 1000, height: 800 } });
    await seedConfiguredOpenRouter(context);
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    await routeProvider(page, { streams: [["这是流式生成的短回答。"]] });
    await page.goto(app.baseUrl, { waitUntil: "networkidle" });

    // 8a. Import a legacy 480x580 hole (no autoHeight) and verify it stays 580px.
    const legacyHole = toPersistedHole({
      hole_id: createWhimsicalHoleId(),
      title: "Legacy",
      root_id: "legacy-r",
      created_at: "2026-12-18T00:00:00.000Z",
      nodes: [projectNode(makeNode({
        id: "legacy-r",
        parent_id: null,
        title: "Legacy",
        markdown: SHORT_MD,
        position: { x: 0, y: 0 },
        size: { w: 480, h: 580 },
        status: "answered",
        read: true,
      }), "persist")],
    });
    await importHoles(page, [legacyHole]);
    await page.waitForFunction(() => document.querySelector(".card.root")?.style.height === "580px");
    assert.equal(Math.round(await page.locator(".card.root").evaluate((el) => el.offsetHeight)), 580);
    console.log("ok 8a: real web legacy hole stays 580px");

    // 8b. Create a new short markdown hole via the composer UI, wait for settle, reload, verify persisted.
    await page.click("#t-new");
    await page.fill("#composer-input", `# 短标题\n\n${SHORT_MD}`);
    await page.click("#composer-primary");
    await page.waitForFunction(() => {
      const card = document.querySelector(".card.root");
      return card && card.textContent?.includes("短标题") && /^\d+px$/.test(card.style.height);
    });
    const settledH = Math.round(await page.locator(".card.root").evaluate((el) => el.offsetHeight));
    assert.ok(settledH >= 170 && settledH <= 260, `expected compact new web height 170-260, got ${settledH}`);
    await page.reload({ waitUntil: "networkidle" });
    await page.locator(".card.root").waitFor();
    const afterReloadH = Math.round(await page.locator(".card.root").evaluate((el) => el.offsetHeight));
    assert.equal(afterReloadH, settledH, `expected height ${settledH} to survive reload, got ${afterReloadH}`);
    console.log(`ok 8b: real web new short markdown settled=${settledH}px and survived reload`);
    await context.close();
  } finally {
    await app.close();
  }

  // 9. Real server-mode visitor vs admin boundary.
  const upstream = await startMockUpstream({ chunkDelayMs: 5 });
  const host = await startServerHost({ env: { LLM_BASE_URL: upstream.baseUrl } });
  try {
    const hole = createHoleFromMarkdown({ title: "ServerShort", markdown: SHORT_MD });
    await host.storage.saveHole(toPersistedHole(hole));

    // Visitor opens: sees compact card, sends zero writes, autoHeight stays true on server.
    const vCtx = await browser.newContext({ viewport: { width: 1000, height: 800 } });
    const vPage = await vCtx.newPage();
    const visitorWrites = [];
    vPage.on("request", (req) => {
      if (req.method() !== "GET" && req.method() !== "HEAD" && req.url().includes("/api/")) visitorWrites.push(`${req.method()} ${req.url()}`);
    });
    await vPage.goto(`${host.baseUrl}/${hole.hole_id}`, { waitUntil: "networkidle" });
    await vPage.locator(".card.root").waitFor();
    await vPage.waitForTimeout(700);
    const vH = Math.round(await vPage.locator(".card.root").evaluate((el) => el.offsetHeight));
    assert.ok(vH >= 170 && vH <= 240, `expected compact visitor height 170-240, got ${vH}`);
    assert.equal(visitorWrites.length, 0, `visitor sent writes: ${visitorWrites.join(", ")}`);
    const afterVisitor = await host.storage.loadHole(hole.hole_id);
    assert.equal(afterVisitor.nodes[0].extensions.canvas.autoHeight, true);
    await vCtx.close();

    // Admin opens: settles once and persists compact size with autoHeight removed.
    const aCtx = await browser.newContext({ viewport: { width: 1000, height: 800 } });
    await aCtx.addInitScript((key) => {
      try { localStorage.setItem("rh-admin-key", key); } catch {}
    }, TEST_ADMIN_KEY);
    const aPage = await aCtx.newPage();
    await aPage.goto(`${host.baseUrl}/${hole.hole_id}`, { waitUntil: "networkidle" });
    await aPage.locator(".card.root").waitFor();
    await aPage.waitForTimeout(900);
    const aH = Math.round(await aPage.locator(".card.root").evaluate((el) => el.offsetHeight));
    assert.ok(aH >= 170 && aH <= 240, `expected compact admin height 170-240, got ${aH}`);
    const afterAdmin = await host.storage.loadHole(hole.hole_id);
    assert.equal(afterAdmin.nodes[0].size?.h, aH);
    assert.equal(afterAdmin.nodes[0].extensions?.canvas?.autoHeight, undefined);
    await aCtx.close();
    console.log("ok 9: server-mode visitor zero-write & admin settle-once boundary");
  } finally {
    await host.close();
    await upstream.close();
  }

  assert.equal(errors.length, 0, `page errors: ${errors.join("; ")}`);
  console.log("root-card-height verification passed");
} finally {
  await browser.close();
}

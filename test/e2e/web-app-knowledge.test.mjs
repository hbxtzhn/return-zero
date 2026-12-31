/** @protects the personal knowledge layer: document tags, no automatic generation, the knowledge graph home, cross-document search, card links, in-place body editing, and the single-field start composer. */
import assert from "node:assert/strict";
import path from "node:path";
import { buildHole, importHoles, sampleLibrary } from "../support/knowledge-fixtures.mjs";
import { routeProvider, seedConfiguredOpenRouter } from "../support/provider-mock.mjs";
import { assertActionRow, bootWebApp } from "../support/web-app-harness.mjs";

// Screenshots only when asked for (RABBITHOLE_SHOTS_DIR), for design review.
const SHOTS = process.env.RABBITHOLE_SHOTS_DIR || "";

const app = await bootWebApp();
const { browser, baseUrl } = app;
try {
  await verifyTags();
  await verifyNoBackgroundGeneration();
  await verifyGraph();
  await verifyGlobalSearch();
  await verifyCardLinks();
  await verifyBodyEditing();
  await verifyComposer();
  console.log("web app knowledge verification passed");
} finally {
  await app.close();
}

async function freshPage({ clipboard = false, provider = {} } = {}) {
  const context = await browser.newContext({ locale: "zh-CN", viewport: { width: 1280, height: 820 } });
  if (clipboard) await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: baseUrl });
  await seedConfiguredOpenRouter(context);
  const page = await context.newPage();
  await routeProvider(page, provider);
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  return { context, page };
}

async function openRootMenu(page) {
  await page.locator(".card.root .card-more").click();
  await page.locator("#cardmenu.visible").waitFor();
}

async function verifyTags() {
  const { context, page } = await freshPage();
  try {
    const [first, second] = [
      buildHole({ title: "Tag source", tags: ["networking"], markdown: "# Tag source\n\nAlpha words." }),
      buildHole({ title: "Tag target", markdown: "# Tag target\n\nBeta words.",
        branches: [{ quote: "Beta", question: "Why?", title: "Beta branch", markdown: "Branch body." }] }),
    ];
    // The second import is the open document: it has a branch and no tags yet.
    await importHoles(page, [first, second]);

    // Only the root card's menu offers tags.
    await page.locator(".card:not(.root) .card-more").first().click();
    await page.locator("#cardmenu.visible").waitFor();
    assert.equal(await page.locator("#cm-tags").isVisible(), false, "a branch card's menu has no 标签 row");
    await page.keyboard.press("Escape");
    await openRootMenu(page);
    assert.equal(await page.locator("#cm-tags").isVisible(), true, "the root card menu should offer 标签");
    await page.keyboard.press("Escape");

    await openRootMenu(page);
    await page.locator("#cm-tags").click();
    await page.locator("#tagpop.visible").waitFor();
    await page.waitForFunction(() => document.activeElement?.id === "tag-input", null, { timeout: 2000 })
      .catch(() => assert.fail("the tag field takes focus"));
    // The library's existing tags are offered.
    await page.locator("#tag-suggest .tag-option", { hasText: "networking" }).waitFor();
    await page.locator("#tag-suggest .tag-option", { hasText: "networking" }).click();
    await page.fill("#tag-input", "  shared   reading ");
    await page.keyboard.press("Enter");
    await page.fill("#tag-input", "Shared reading");
    await page.keyboard.press("Enter");
    const pills = await page.locator("#tagpop .tag-pill-label").allTextContents();
    assert.deepEqual(pills, ["networking", "shared reading"], "tags are trimmed, collapsed, and de-duplicated");
    await page.locator('#tagpop [aria-label="移除标签 networking"]').click();
    assert.deepEqual(await page.locator("#tagpop .tag-pill-label").allTextContents(), ["shared reading"]);
    await page.keyboard.press("Escape");
    await page.locator("#tagpop.visible").waitFor({ state: "detached" }).catch(() => {});

    // Persisted on the root's extensions and survives a reload.
    const stored = await page.evaluate(() => window.__rabbitholeTest.readStoredHole());
    const root = stored.nodes.find((node) => node.id === stored.root_id);
    assert.deepEqual(root.extensions.tags, ["shared reading"], "tags persist on the root node's extensions");
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForSelector(".card.root .doc-content[data-node-id]");
    await openRootMenu(page);
    await page.locator("#cm-tags").click();
    assert.deepEqual(await page.locator("#tagpop .tag-pill-label").allTextContents(), ["shared reading"], "tags survive reload");
    await page.keyboard.press("Escape");

    // And travel through a .rabbithole export.
    const exported = await page.evaluate(() => window.__rabbitholeTest.exportPortable());
    const exportedRoot = exported.hole.nodes.find((node) => node.id === exported.hole.root_id);
    assert.deepEqual(exportedRoot.extensions.tags, ["shared reading"], "tags round-trip through .rabbithole export");
  } finally {
    await context.close();
  }
}

async function verifyNoBackgroundGeneration() {
  /** @type {any[]} */
  const tagCalls = [];
  const { context, page } = await freshPage({ provider: {
    onProviderCall: (/** @type {any} */ body) => tagCalls.push(body),
  } });
  try {
    const landingRequests = await page.evaluate(() => performance.getEntriesByType("resource").map((entry) => new URL(entry.name).pathname));
    assert.ok(!landingRequests.some((url) => /\/(server-runtime-|capture-page-|tag-suggestions-|tag-suggest-v1-|api\/status)/.test(url)),
      "local startup skips server and tag generation requests");
    await importHoles(page, [buildHole({ title: "Already tagged", tags: ["networking"], markdown: "# Already tagged\n\nPackets." })]);
    assert.equal(tagCalls.length, 0, "opening an existing .rabbithole file asks for nothing");

    await page.evaluate(() => window.__rabbitholeTest.createDocument("# TCP slow start\n\nHow the congestion window grows after a loss."));
    await page.locator(".card.root .doc-content", { hasText: "congestion window" }).waitFor();
  assert.equal(await page.locator(".tag-suggest-row").count(), 0);
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForSelector(".card.root .doc-content[data-node-id]");
    assert.equal(await page.locator(".card.root .tag-suggest-row").count(), 0, "dismissed suggestions stay gone");
    assert.equal(tagCalls.length, 0, "import and reload do not call a model");
  } finally {
    await context.close();
  }
}

async function graphPlates(page) {
  return page.$$eval("#graph .graph-plate", (rects) => rects.map((rect) => [rect.getAttribute("x"), rect.getAttribute("y")].join(",")).sort());
}

async function verifyGraph() {
  // An empty library still opens on the blank start, not an empty map.
  {
    const { context, page } = await freshPage();
    try {
      await page.waitForSelector("#blank-start:not([hidden])");
      assert.equal(await page.locator("#graph").isVisible(), false, "no documents: the blank start, not a graph");
    } finally {
      await context.close();
    }
  }
  const { context, page } = await freshPage();
  try {
    await importHoles(page, sampleLibrary());
    // The brand mark is the way home.
    assert.equal(await page.getAttribute("#t-project", "aria-label"), "回到大图");
    assert.equal(await page.locator("#project-menu").count(), 0, "the old project menu is gone");
    await page.click("#t-project");
    await page.waitForSelector("#graph .graph-plate");
    assert.equal(new URL(page.url()).pathname, "/", "home has no document in its address");
    assert.equal(await page.locator("#graph .graph-plate").count(), 6, "every document is a plate");
    assert.equal(await page.locator("#graph .graph-hub").count(), 4, "every tag is a hub");
    assert.equal(await page.locator("#graph .graph-edge.tag").count(), 7, "one dashed edge per document tag; the untagged document floats free");
    assert((await page.locator("#graph .graph-card.note").count()) >= 1, "notes are dashed miniatures");
    const branchEdges = await page.locator("#graph .graph-edge:not(.tag)").count();
    assert.equal(branchEdges, await page.locator("#graph .graph-card").count(), "every branch card hangs on one hairline");

    // Deterministic: the same library lands in the same places after a reload.
    const before = await graphPlates(page);
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForSelector("#graph .graph-plate");
    assert.deepEqual(await graphPlates(page), before, "the graph layout is stable across opens");

    // Hover lights the path back to the root and names the card.
    const deep = page.locator('#graph .graph-card[data-node]', { hasText: "" }).nth(1);
    const box = await deep.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.locator(".graph-tip:not([hidden])").waitFor();
    assert((await page.locator("#graph .graph-plate.lit").count()) === 1, "the lit path reaches the document's plate");
    assert((await page.locator("#graph .graph-edge.lit").count()) >= 1, "the lit path runs along its hairlines");
    assert((await page.locator(".graph-tip").textContent()).trim().length > 0, "hover shows the card title");

    // The canvas's gestures: drag and a plain wheel pan; Ctrl+wheel and a
    // two-finger pinch zoom; the toolbar zoom label follows.
    const transform = () => page.getAttribute("#graph .graph-world", "transform");
    const scaleOf = (value) => Number(/scale\(([\d.]+)\)/.exec(value)[1]);
    const t0 = await transform();
    await page.mouse.move(200, 600);
    await page.mouse.down();
    await page.mouse.move(320, 560, { steps: 6 });
    await page.mouse.up();
    assert.notEqual(await transform(), t0, "dragging pans the graph");
    const label0 = await page.textContent("#zoom-label");
    const beforeWheel = await transform();
    await page.mouse.move(640, 400);
    await page.mouse.wheel(0, 240);
    await page.waitForFunction((previous) => document.querySelector("#graph .graph-world").getAttribute("transform") !== previous, beforeWheel);
    const afterWheel = await transform();
    assert.equal(scaleOf(afterWheel), scaleOf(beforeWheel), "a plain wheel pans, it does not zoom");
    assert.equal(await page.textContent("#zoom-label"), label0, "panning leaves the zoom label alone");
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, -240);
    await page.keyboard.up("Control");
    await page.waitForFunction((previous) => document.getElementById("zoom-label").textContent !== previous, label0);
    assert(scaleOf(await transform()) > scaleOf(afterWheel), "Ctrl+wheel zooms in");
    const beforePinch = scaleOf(await transform());
    await page.evaluate(() => {
      const svg = document.querySelector("#graph .graph-svg");
      const fire = (type, id, x, y) => svg.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: "touch", clientX: x, clientY: y, bubbles: true, isPrimary: id === 1 }));
      // Ctrl+wheel above may already sit at the 250% ceiling: pinch inward.
      fire("pointerdown", 1, 500, 400);
      fire("pointerdown", 2, 800, 400);
      fire("pointermove", 2, 700, 400);
      fire("pointermove", 1, 600, 400);
      fire("pointerup", 2, 700, 400);
      fire("pointerup", 1, 600, 400);
    });
    assert(scaleOf(await transform()) < beforePinch, "bringing two fingers together zooms out");

    // Clicking a card opens its document and focuses that card.
    // From a fresh view, click a card that is on screen.
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForSelector("#graph .graph-plate");
    const pick = await page.$$eval("#graph .graph-card[data-node]", (cards) => {
      for (const card of cards) {
        const r = card.getBoundingClientRect();
        const x = r.left + r.width / 2, y = r.top + r.height / 2;
        if (x > 40 && y > 140 && x < innerWidth - 40 && y < innerHeight - 40 && document.elementFromPoint(x, y) === card) {
          return { x, y, holeId: card.getAttribute("data-hole"), nodeId: card.getAttribute("data-node") };
        }
      }
      return null;
    });
    assert(pick, "a card is visible in the fitted graph");
    const { holeId, nodeId } = pick;
    await page.mouse.click(pick.x, pick.y);
    await page.waitForFunction((id) => window.__rabbitholeTest?.currentHoleId?.() === id, holeId);
    await page.waitForSelector(`.card.current[data-id="${nodeId}"]`);
    assert.equal(await page.locator("#graph").isVisible(), false, "the graph leaves when a document opens");

    // M typed into a field is text, not navigation.
    const root = page.locator(".card.root");
    await root.locator(".nc-handle").focus();
    await page.keyboard.press("Enter");
    const drawer = root.locator(".nc-inner textarea");
    await drawer.waitFor();
    await drawer.focus();
    await page.keyboard.press("m");
    assert.equal(await drawer.inputValue(), "m", "M types into the field");
    assert.notEqual(new URL(page.url()).pathname, "/", "M typed in a field does not leave the document");
    await drawer.fill("");
    await page.locator("#viewport").click({ position: { x: 20, y: 400 } });
    await page.keyboard.press("m");
    await page.waitForSelector("#graph .graph-plate");
    assert.equal(new URL(page.url()).pathname, "/", "M returns to the graph");
    // Browser Back returns to the document.
    await page.goBack();
    await page.waitForFunction((id) => window.__rabbitholeTest?.currentHoleId?.() === id, holeId);
  } finally {
    await context.close();
  }
}

async function verifyGlobalSearch() {
  const { context, page } = await freshPage();
  try {
    const library = sampleLibrary();
    await importHoles(page, library);
    const openTitle = "SICP 读书笔记";
    assert.equal(await page.locator(".card.root .card-title, .card.root").first().textContent().then((t) => t.includes(openTitle)), true);

    // Opening ⌘K is immediate; other documents fill in behind it.
    await page.keyboard.press("Control+k");
    await page.locator("#palette.visible").waitFor();
    await page.fill("#pal-text", "写给人读");
    // This document's own hit is listed first.
    await page.locator(".pal-item:not([hidden])").first().waitFor();
    await page.fill("#pal-text", "重放");
    const other = page.locator(".pal-item:not([hidden])", { hasText: "0-RTT 为什么有重放风险" });
    await other.waitFor();
    assert.equal((await other.locator(".pal-doc").textContent()).trim(), "QUIC 连接建立", "other-document hits name their document");

    // A query matching both: the open document's results come first, then the heading, then the rest.
    await page.fill("#pal-text", "是");
    await page.locator(".pal-group:not([hidden])").waitFor();
    const order = await page.$$eval("#pal-results > :not([hidden])", (els) => els.map((el) => el.classList.contains("pal-group") ? "group" : el.textContent));
    const groupAt = order.indexOf("group");
    assert(groupAt > 0, `the other-documents heading follows this document's hits (${JSON.stringify(order)})`);

    // Picking another document's card switches to it and focuses that card.
    await page.fill("#pal-text", "重放");
    await other.waitFor();
    await other.click();
    await page.waitForSelector('.card.current', { state: "attached" });
    await page.locator(".card.current", { hasText: "0-RTT 为什么有重放风险" }).waitFor();
    assert.notEqual(await page.evaluate(() => window.__rabbitholeTest.currentHoleId()), null);

    // At home ⌘K spans every document.
    await page.keyboard.press("m");
    await page.waitForSelector("#graph .graph-plate");
    await page.keyboard.press("Control+k");
    await page.locator("#palette.visible").waitFor();
    assert.equal(await page.getAttribute("#pal-text", "placeholder"), "搜索全部文档…");
    await page.fill("#pal-text", "随机超时");
    const hit = page.locator(".pal-item:not([hidden])", { hasText: "为什么要随机超时" });
    await hit.waitFor();
    await page.keyboard.press("Enter");
    await page.locator(".card.current", { hasText: "为什么要随机超时" }).waitFor();
  } finally {
    await context.close();
  }
}

async function verifyCardLinks() {
  const { context, page } = await freshPage({ clipboard: true });
  try {
    await importHoles(page, sampleLibrary().slice(0, 2));
    const branch = page.locator(".card:not(.root)", { hasText: "ECDHE 是什么" });
    const nodeId = await branch.getAttribute("data-id");
    const holeId = await page.evaluate(() => window.__rabbitholeTest.currentHoleId());
    await branch.locator(".card-more").click();
    await page.locator("#cardmenu.visible").waitFor();
    // The link row sits directly under Copy as Markdown.
    const rows = await page.$$eval("#cardmenu .sm-item", (items) => items.filter((item) => item.style.display !== "none").map((item) => item.id));
    assert.equal(rows[rows.indexOf("cm-copy") + 1], "cm-link", "复制链接 follows Copy as Markdown");
    await page.click("#cm-link");
    await page.locator("#hint", { hasText: "已复制链接" }).waitFor();
    const link = await page.evaluate(() => navigator.clipboard.readText());
    assert.equal(link, `${new URL(page.url()).origin}/${holeId}#card=${encodeURIComponent(nodeId)}`, "the link names the document and the card");

    // Opening the link — from home, in a fresh tab — lands on that card.
    const other = await context.newPage();
    await routeProvider(other);
    await other.goto(link, { waitUntil: "networkidle" });
    await other.waitForSelector(`.card.current[data-id="${nodeId}"]`);
    assert.equal(new URL(other.url()).hash, "", "the card fragment is consumed so it does not follow the next document");
    await other.close();

    // Pasting a card link into the address bar of an open tab moves to the card.
    await page.click("#t-project");
    await page.waitForSelector("#graph .graph-plate");
    await page.evaluate((target) => { location.hash = new URL(target).hash; history.replaceState(null, "", new URL(target).pathname + new URL(target).hash); window.dispatchEvent(new HashChangeEvent("hashchange")); }, link);
    await page.waitForSelector(`.card.current[data-id="${nodeId}"]`);
  } finally {
    await context.close();
  }
}

async function markText(page, childId) {
  return page.$$eval(`.card.root .doc-content mark[data-child="${childId}"]`, (marks) => marks.map((mark) => mark.textContent).join(""));
}

async function verifyBodyEditing() {
  const { context, page } = await freshPage();
  try {
    const hole = buildHole({
      title: "Edit fixture",
      markdown: "# Edit fixture\n\nThe first claim stays. The doomed phrase goes away. An echo here, and an echo there.",
      branches: [
        { quote: "first claim", question: "Why?", title: "Kept branch", markdown: "Kept body." },
        { quote: "doomed phrase", question: "Why?", title: "Lost branch", markdown: "Lost body." },
        { quote: "an echo", occurrence: 1, question: "Which?", title: "Echo branch", markdown: "Second echo body." },
        { quote: "stays", title: "A note", markdown: "Margin note.", note: true },
      ],
    });
    await importHoles(page, [hole]);
    const ids = Object.fromEntries(hole.nodes.map((node) => [node.title, node.id]));
    // "an echo" (lower-case) occurs once, at the second echo; the first is "An echo".
    assert.equal(await markText(page, ids["Echo branch"]), "an echo");

    // Notes keep their own editor; answered documents offer 编辑正文.
    const note = page.locator(`.card[data-id="${ids["A note"]}"]`);
    if (await note.count()) {
      await note.locator(".card-more").click();
      await page.locator("#cardmenu.visible").waitFor();
      assert.equal(await page.locator("#cm-edit-body").isVisible(), false, "a note card has no 编辑正文");
      await page.keyboard.press("Escape");
    }
    await page.locator(".card.root .card-more").click();
    await page.locator("#cardmenu.visible").waitFor();
    const rows = await page.$$eval("#cardmenu .sm-item", (items) => items.filter((item) => item.style.display !== "none").map((item) => item.id));
    assert.equal(rows[rows.indexOf("cm-rename") + 1], "cm-edit-body", "编辑正文 follows Rename");
    await page.click("#cm-edit-body");
    const editor = page.locator(".card.root .body-editor");
    await editor.waitFor();
    assert.equal(await editor.inputValue(), hole.nodes[0].markdown, "the editor holds the Markdown source");
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("body-editor")), true);

    // Esc cancels without a trace.
    await editor.fill("# Edit fixture\n\nScratch.");
    await editor.dispatchEvent("keydown", { key: "Escape", isComposing: true });
    await editor.dispatchEvent("keydown", { key: "Escape", keyCode: 229 });
    assert.ok(await editor.isVisible(), "dismissing IME candidates must keep the editor open");
    assert.equal(await editor.inputValue(), "# Edit fixture\n\nScratch.");
    await page.keyboard.press("Escape");
    await editor.waitFor({ state: "detached" });
    assert.equal(await markText(page, ids["Kept branch"]), "first claim", "cancel leaves the text and marks alone");

    // Save: text moves, one quote is deleted, one quote is ambiguous.
    await page.locator(".card.root .card-more").click();
    await page.locator("#cardmenu.visible").waitFor();
    await page.click("#cm-edit-body");
    await editor.waitFor();
    const edited = "# Edit fixture\n\nA new opening paragraph pushes everything along, an echo included.\n\nThe first claim stays. An echo here, and an echo there.";
    await editor.fill(edited);
    await page.locator(".card.root .body-edit-actions [data-commit=\"save\"]").waitFor();
    await editor.press("Control+Enter");
    await editor.waitFor({ state: "detached" });
    await page.locator(".card.root .doc-content", { hasText: "A new opening paragraph" }).waitFor();
    assert.equal(await markText(page, ids["Kept branch"]), "first claim", "a moved quote is found again");
    assert.equal(await markText(page, ids["Lost branch"]), "", "a deleted quote loses its mark");
    assert.equal(await page.locator(`.card[data-id="${ids["Lost branch"]}"]`).count(), 1, "…but keeps its card");
    // Two matches now: the one nearest the old place wins.
    const echoAt = await page.$eval(`.card.root .doc-content mark[data-child="${ids["Echo branch"]}"]`, (mark) => {
      const root = mark.closest(".doc-content");
      const range = document.createRange();
      range.selectNodeContents(root);
      range.setEndBefore(mark);
      return range.toString().length;
    });
    const rendered = await page.$eval(".card.root .doc-content", (dc) => dc.textContent);
    const oldAt = hole.nodes.find((node) => node.id === ids["Echo branch"]).origin.anchor.offset_start;
    const first = rendered.indexOf("an echo"), last = rendered.lastIndexOf("an echo");
    assert.notEqual(first, last, "the edit made the quote ambiguous");
    const nearest = Math.abs(first - oldAt) <= Math.abs(last - oldAt) ? first : last;
    assert.equal(echoAt, nearest, "of several matches, the one nearest the old offset wins");

    // Persisted through the reducer, and the marks survive a reload.
    await page.waitForTimeout(800);
    const edgesAfterSave = await page.$$eval("#edges path", (paths) => paths.map((path) => path.getAttribute("d")).sort());
    const stored = await page.evaluate(() => window.__rabbitholeTest.readStoredHole());
    const byId = Object.fromEntries(stored.nodes.map((node) => [node.id, node]));
    assert.equal(byId[stored.root_id].markdown.replace(/\s*<!--.*?-->/g, "").trim(), edited.trim());
    assert.equal(byId[ids["Lost branch"]].origin.anchor, null, "the lost branch's anchor is cleared");
    assert(byId[ids["Kept branch"]].origin.anchor.offset_start > 0);
    await page.reload({ waitUntil: "networkidle" });
    await page.locator(".card.root .doc-content", { hasText: "A new opening paragraph" }).waitFor();
    assert.equal(await markText(page, ids["Kept branch"]), "first claim", "relocated marks survive reload");
    assert.equal(await markText(page, ids["Echo branch"]), "an echo");
    await page.waitForTimeout(400);
    const edgesAfterReload = await page.$$eval("#edges path", (paths) => paths.map((path) => path.getAttribute("d")).sort());
    assert.deepEqual(edgesAfterSave, edgesAfterReload, "after saving, edges already leave from the relocated marks");
  } finally {
    await context.close();
  }
}

async function verifyComposer() {
  const { context, page } = await freshPage();
  try {
    await page.waitForSelector("#blank-start:not([hidden])");
    await page.keyboard.press("n");
    await page.locator("#composer-modal:not([hidden])").waitFor();
    await page.waitForFunction(() => document.activeElement?.id === "composer-input");
    assert.equal(await page.locator(".composer-path").count(), 0, "one field, not a menu of paths");
    assert.equal(await page.textContent("#composer-primary"), "开始");
    assert.equal(await page.isDisabled("#composer-primary"), true, "nothing to start from yet");
    assert.equal(await page.textContent("#composer-hint"), "可拖入 PDF 或 Markdown");
    const commands = page.locator(".composer-foot > button");
    await assertActionRow(commands, 2, 34, { equalWidth: true });

    // A short line is a question.
    await page.fill("#composer-input", "为什么天空是蓝的？");
    assert.equal(await page.textContent("#composer-primary"), "提问");
    assert.equal(await page.getAttribute("#composer-card", "data-path"), "ask");

    // A lone address is a link — and one click says "no, ask about it".
    await page.fill("#composer-input", "https://example.com/paper");
    assert.equal(await page.textContent("#composer-primary"), "导入网页");
    assert.equal(await page.getAttribute("#composer-card", "data-path"), "url", "the field goes single-line for a link");
    assert.equal(await page.textContent("#composer-hint"), "改为提问");
    await page.setViewportSize({ width: 375, height: 812 });
    await assertActionRow(commands, 2, 44, { equalWidth: true });
    await page.setViewportSize({ width: 1280, height: 820 });
    await page.click("#composer-hint [data-composer-as-ask]");
    assert.equal(await page.textContent("#composer-primary"), "提问", "改为提问 overrides the guess");
    assert.equal(await page.getAttribute("#composer-card", "data-path"), "ask");

    // A long text is a document: Enter is a newline, Ctrl+Enter imports.
    const doc = "# Pasted notes\n\nFirst paragraph of pasted notes.\n\nSecond paragraph.";
    await page.fill("#composer-input", doc);
    assert.equal(await page.textContent("#composer-primary"), "导入文档");
    assert.match(await page.textContent("#composer-hint"), /改为提问/, "the hint always offers 改为提问 for a guess");
    await page.focus("#composer-input");
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    assert.equal(await page.locator("#composer-modal").isVisible(), true, "Enter keeps writing a document");
    // The file path is still one click away.
    const chooser = page.waitForEvent("filechooser");
    await page.click("#composer-file");
    await chooser;
    await page.focus("#composer-input");
    await page.keyboard.press("Control+Enter");
    await page.locator(".card.root .doc-content", { hasText: "Second paragraph." }).waitFor();
    await page.click("#t-settings");
    await page.click('[data-settings-section="appearance"]');
    await page.click('[data-output-language="en"]');
    await page.keyboard.press("Escape");
    await page.click("#t-new");
    await page.fill("#composer-input", "https://github.com/example/demo");
    assert.equal(await page.innerText("#composer-hint"), "Public repos only. Add a question after the URL · Ask instead");
  } finally {
    await context.close();
  }
}

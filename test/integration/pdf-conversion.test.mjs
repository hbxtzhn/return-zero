/** @protects pdf conversion capability contracts. */
import assert from "node:assert/strict";
import test from "node:test";
import { validateAssetName } from "../../src/core/assets.js";
import { createHash } from "node:crypto";
import * as napiCanvas from "@napi-rs/canvas";
import { DirectRabbitholeHost, createHoleFromMarkdown } from "../../src/web/transport/direct-host.js";
import { ProviderError } from "../../src/web/provider/errors.js";
import { readAttentionPdf } from "../support/attention-pdf.mjs";
(/** @type {any} */ (globalThis)).FileReader ||= class { constructor() { this.result = null; this.onload = null; } readAsDataURL(blob) { blob.arrayBuffer().then((bytes) => { this.result = `data:${blob.type};base64,${Buffer.from(bytes).toString("base64")}`; this.onload?.(); }); } };
for (const name of ["DOMMatrix", "DOMPoint", "DOMRect", "Path2D", "ImageData"]) if (!globalThis[name] && napiCanvas[name]) globalThis[name] = napiCanvas[name];
(/** @type {any} */ (globalThis)).document ||= { baseURI: "file:///", getElementById: () => null, createElement(tag) { if (tag !== "canvas") throw new Error(`Unexpected element ${tag}`); const canvas = napiCanvas.createCanvas(1, 1); canvas.toBlob = (callback) => callback(new Blob([/** @type {any} */ (canvas.toBuffer("image/png"))], { type: "image/png" })); return canvas; } };
(/** @type {any} */ (globalThis)).location ||= { protocol: "file:" };

const ORIGINAL = "# PDF\n\nOriginal body line";
const assets = new Map();
const attentionSource = await readAttentionPdf();
// Real provenance lines, offsets valid against ORIGINAL only — conversion
// replaces the body, so any code that re-normalizes mid-run fails against them.
const fixture = ({ converting = false, markdown = ORIGINAL, pages = 2, sourceBytes = attentionSource } = {}) => {
  const sourceSha256 = createHash("sha256").update(sourceBytes).digest("hex");
  const sourceAsset = `pdf-${sourceSha256}.pdf`;
  assets.set(sourceAsset, new Blob([sourceBytes], { type: "application/pdf" }));
  const hole = createHoleFromMarkdown({ title: "PDF", markdown });
  hole.nodes[0].extensions.pdf = {
    version: 2, source: { asset: sourceAsset, sha256: sourceSha256, byte_length: sourceBytes.length }, page_count: pages,
    pages: Array.from({ length: pages }, (_, i) => ({ n: i + 1, view: [0, 0, 612, 792], rotate: 0, user_unit: 1 })),
    lines: [{ p: 1, s: 7, e: converting ? ORIGINAL.length : markdown.length }],
    notes: [], converting, converted: false, original_markdown: converting ? ORIGINAL : null,
  };
  return hole;
};
const store = { saveHole: async () => {}, getAsset: async (_id, name) => assets.get(name), listAssets: async () => [...assets.keys()], putAsset: async (_id, name, blob) => assets.set(name, blob) };
const settle = async (predicate) => { for (let i = 0; i < 1000 && !predicate(); i++) await new Promise((resolve) => setTimeout(resolve, 5)); };

// ---- capability gate rejects conversion before starting --------------------
{
  const provider = { async *transcribePages() { throw new Error("must not run"); } };
  const host = new DirectRabbitholeHost({ store, hole: fixture(), provider, getPdfTranscriptionCapability: () => ({ available: false, reason: "Install a local vision model." }) });
  const result = await host.handleBrowserEvent({ type: "convert_pdf", node_id: host.state.root_id });
  assert.deepEqual(result, { ok: false, error: "Install a local vision model." });
  assert.equal(host.state.nodes.get(host.state.root_id).source.converting, false);
}

// ---- streamed commit, converted flag, and stash preservation ---------------
{
  const provider = { async *transcribePages({ pages, tail }) { assert.equal(pages.length, 2); assert.equal(tail, ""); yield { type: "text", delta: "# Converted\n\nFaithful text." }; } };
  const host = new DirectRabbitholeHost({ store, hole: fixture(), provider }), rootId = host.state.root_id, events = [];
  host.onEvent = (event) => events.push(event);
  const note = await host.handleBrowserEvent({
    type: "node_create",
    id: "pdf-note",
    parent_id: rootId,
    title: "PDF note",
    markdown: "This marginalia must not retire conversion.",
    origin: { kind: "note", selected_text: "Original", anchor: { offset_start: 7, offset_end: 15 }, branch_type: "selection" },
    position: { x: 700, y: 0 },
  });
  assert.equal(note.ok, true);
  const start = await host.handleBrowserEvent({ type: "convert_pdf", node_id: rootId });
  assert.equal(start.ok, true, `a note child must not block web PDF conversion: ${start.error || ""}`);
  await settle(() => host.state.nodes.get(rootId).source.converted);
  const node = host.state.nodes.get(rootId);
  assert.equal(node.markdown, "# Converted\n\nFaithful text.");
  const pdf = node.source;
  assert.equal(pdf.converted, true);
  assert.equal(pdf.pages.length, 2, "finish must preserve the page stash");
  assert.equal(pdf.lines.length, 1, "finish must preserve the provenance stash");
  assert.equal(pdf.original_markdown, ORIGINAL, "finish must keep the stashed original");
  assert(events.some((event) => event.type === "pdf_convert_progress"));
}

// ---- provider failure mid-run: restore + toast ------------------------------
{
  const provider = { async *transcribePages() { yield { type: "text", delta: "" }; throw new Error("model exploded"); } };
  const toasts = [];
  const host = new DirectRabbitholeHost({ store, hole: fixture(), provider, onToast: (toast) => toasts.push(toast) });
  const rootId = host.state.root_id;
  await host.handleBrowserEvent({ type: "convert_pdf", node_id: rootId });
  await settle(() => toasts.length > 0);
  const node = host.state.nodes.get(rootId);
  assert.equal(node.markdown, ORIGINAL, "failure must restore the original body");
  assert.equal(node.source.converting, false);
  assert.equal(node.source.pages.length, 2, "failure restore must preserve the extension");
  assert.match(toasts[0].message, /PDF conversion failed: model exploded/);
}

// ---- bridge payload cap: halve once and preserve page order -----------------
{
  const pageCounts = [];
  const provider = { async *transcribePages({ pages }) {
    pageCounts.push(pages.length);
    if (pages.length === 5) throw new ProviderError("Too large.", { status: 413, code: "payload_too_large" });
    yield { type: "text", delta: pages.map((page) => `page ${page.n}`).join(", ") };
  } };
  const host = new DirectRabbitholeHost({ store, hole: fixture({ pages: 5 }), provider });
  const rootId = host.state.root_id;
  await host.handleBrowserEvent({ type: "convert_pdf", node_id: rootId });
  await settle(() => host.state.nodes.get(rootId).source.converted);
  assert.deepEqual(pageCounts, [5, 3, 2], "payload_too_large retries one halved 3+2 batch");
  assert.equal(host.state.nodes.get(rootId).markdown, "page 1, page 2, page 3\n\npage 4, page 5");
}

// ---- cancel mid-run (after a committed batch): restore, no toast ------------
{
  const provider = { async *transcribePages({ pages }, signal) {
    if (pages[0].n === 1) { yield { type: "text", delta: "# Batch one committed" }; return; }
    await new Promise((_, reject) => { const fail = () => reject(new DOMException("Aborted", "AbortError")); if (signal.aborted) fail(); else signal.addEventListener("abort", fail, { once: true }); });
  } };
  const toasts = [];
  const captureToast = (toast) => toasts.push(toast);
  captureToast({ message: "toast-capture-probe" });
  assert.equal(toasts[0].message, "toast-capture-probe");
  toasts.length = 0;
  const host = new DirectRabbitholeHost({ store, hole: fixture({ pages: 6 }), provider, onToast: captureToast });
  const rootId = host.state.root_id;
  await host.handleBrowserEvent({ type: "convert_pdf", node_id: rootId });
  await settle(() => host.state.nodes.get(rootId).markdown.includes("Batch one"));
  assert.equal(host.state.nodes.get(rootId).source.converting, true, `conversion ended before cancellation: ${toasts.map((toast) => toast.message).join("; ")}`);
  await host.handleBrowserEvent({ type: "convert_cancel", node_id: rootId });
  await settle(() => !host.state.nodes.get(rootId).source.converting);
  const node = host.state.nodes.get(rootId);
  assert.equal(node.markdown, ORIGINAL, "cancel after a committed batch must restore the original body");
  assert.equal(node.source.converting, false);
  assert.equal(node.source.pages.length, 6, "cancel restore must preserve the extension");
  assert.deepEqual(toasts, [], "a deliberate cancel is not an error");
}

// ---- hydration restore, including a dirty mid-run persisted body -----------
{
  const clean = new DirectRabbitholeHost({ store, hole: fixture({ converting: true }), provider: null });
  assert.equal(clean.state.nodes.get(clean.state.root_id).markdown, ORIGINAL);
  assert.equal(clean.state.nodes.get(clean.state.root_id).source.converting, false);

  const dirty = new DirectRabbitholeHost({ store, hole: fixture({ converting: true, markdown: "# Half-streamed junk" }), provider: null });
  const restored = dirty.state.nodes.get(dirty.state.root_id);
  assert.equal(restored.markdown, ORIGINAL, "hydration must restore even when the persisted body is the mid-run stream");
  assert.equal(restored.source.converting, false);
  assert.equal(restored.source.pages.length, 2);
}

// Narrow pages keep real rendering cheap across multiple batches and retries.
const documentPdf = new napiCanvas.PDFDocument();
for (let i = 0; i < 26; i++) {
  documentPdf.beginPage(40, 800).fillRect(0, i, 10, 10);
  documentPdf.endPage();
}
const sourceBytes = Buffer.from(documentPdf.close());

async function convert(host) {
  const node_id = host.state.root_id;
  const result = await host.handleBrowserEvent({ type: "convert_pdf", node_id });
  assert.equal(result.ok, true, result.error);
  await settle(() => !host.abortByNode.has(node_id));
  assert(!host.abortByNode.has(node_id));
  return host.state.nodes.get(node_id);
}

for (const count of [11, 12, 26]) await test("stream " + count + " PDF pages", async () => {
  const calls = [];
  const provider = { async *transcribePages({ pages, tail }) {
    calls.push(pages.length);
    if (count === 26 && pages[0].n === 11 && pages.length === 5) throw new ProviderError("Too large.", { status: 413, code: "payload_too_large" });
    if (pages[0].n > 1) assert(tail.endsWith("page " + (pages[0].n - 1)));
    yield { type: "text", delta: pages.map(({ n }) => "page " + n).join("\n\n") };
  } };
  const host = new DirectRabbitholeHost({ store, hole: fixture({ pages: count, sourceBytes, markdown: ORIGINAL.repeat(20) }), provider });
  const node = await convert(host);
  assert.equal(node.source.converted, true);
  assert.equal(node.markdown, Array.from({ length: count }, (_, i) => "page " + (i + 1)).join("\n\n"));
  if (count === 26) assert.deepEqual(calls, [5, 5, 5, 3, 2, 5, 5, 1]);
});

for (const cancel of [false, true]) await test((cancel ? "cancel" : "fail in batch three") + " then retry figures", async () => {
  const registered = [], revoked = [], toasts = [];
  const figures = new Map();
  let retry = false;
  const strictStore = { ...store,
    async putAsset(_id, name, blob) {
      validateAssetName(name);
      if (figures.has(name)) throw new Error("409 conflict");
      figures.set(name, blob);
      if (cancel && !retry) host.handleConvertCancel({ node_id: host.state.root_id });
    },
    async deleteAsset(_id, name) { figures.delete(name); },
  };
  const provider = { async *transcribePages({ pages }) {
    if (!retry && pages[0].n === 11) throw new Error("third batch failed");
    yield { type: "text", delta: pages[0].n === 1 ? "![Diagram](figure:page-001:0.2,0.2,0.5,0.3)" : "More text" };
  } };
  const host = new DirectRabbitholeHost({ store: strictStore, hole: fixture({ pages: cancel ? 1 : 11, sourceBytes }), provider,
    registerAssetUrl: (name) => registered.push(name), revokeAssetUrl: (name) => revoked.push(name), onToast: ({ message }) => toasts.push(message) });
  const restored = await convert(host);
  assert.equal(restored.markdown, ORIGINAL);
  assert.deepEqual(toasts, cancel ? [] : ["PDF conversion failed: third batch failed"]);
  assert.equal(registered.length, 1);
  assert.deepEqual(revoked, registered);
  assert(!figures.has(registered[0]));
  // Simulate a stale file left behind by an interrupted client.
  figures.set(registered[0], new Blob());
  retry = true;
  const converted = await convert(host);
  assert.equal(converted.source.converted, true);
  assert.equal(registered.length, 2);
  assert.notEqual(registered[1], registered[0]);
  assert(converted.markdown.includes("![Diagram](asset:" + registered[1] + ")"));
  assert(figures.has(registered[1]) && figures.has(registered[0]));
});

await test("rollback preserves figures referenced by the restored body", async () => {
  const name = "fig-p001-1-1-12345678.png";
  const markdown = ORIGINAL + "\n\n![Keep](asset:" + name + ")";
  const writes = [], deletes = [], revoked = [];
  const provider = { async *transcribePages({ pages }) {
    if (pages[0].n > 1) throw new Error("stop");
    yield { type: "text", delta: "![Keep](figure:page-001:0.2,0.2,0.5,0.3)" };
  } };
  const host = new DirectRabbitholeHost({ provider, hole: fixture({ pages: 6, sourceBytes, markdown }),
    store: { ...store, putAsset: async (_id, file) => writes.push(file), deleteAsset: async (_id, file) => deletes.push(file) },
    mintRunId: () => "12345678", revokeAssetUrl: (file) => revoked.push(file) });
  assert.equal((await convert(host)).markdown, markdown);
  assert.deepEqual(writes, [name]);
  assert.deepEqual(deletes, []);
  assert.deepEqual(revoked, []);
});

console.log("ok PDF conversion: note-child gate, streamed commit, one halved payload retry, failure/cancel restore, and clean/dirty hydration restore");

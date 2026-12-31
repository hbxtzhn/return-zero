import { RELATIONS, relationsOf, relationLabel, RELATION_TYPES } from "../../core/hole/relations.js";
import { iconSvg } from "../../core/html/icons.js";
import { buttonMarkup, iconButtonMarkup } from "../../core/html/markup.js";
import { escapeHtml } from "../../core/utils.js";
import { openPaletteSection } from "../../ui/palette.js";
import { relatedCards } from "./search.js";
import { revealPdfPage } from "../../ui/pdf-view.js";
import { compareLabel, suggestionsFor } from "./suggestions.js";
import { outputLanguage } from "../settings/settings.js";
import { mode } from "../../ui/core.js";
import { createReferences } from "./references.js";
import { passageRange } from "./passage-range.js";

const PAGE_SIZE = 30;
/** @param {string} label @param {string} name @param {number|string} [index] @param {object} [extra] */
const action = (label, name, index = "", { dataAttrs = {}, ...extra } = {}) => buttonMarkup({ label, className: "related-action", dataAttrs: { action: name, index, ...dataAttrs }, ...extra });

/** One lazy, cancellable index per open document. Neither selecting text nor
 * opening the panel sends text to a model or modifies the document. */
export function createRelated({ library, store, host, hole, canWrite, navigate, ask }) {
  let pending = null;
  let disposed = false;
  let panel = null;
  const currentId = () => host.store?.documentId || hole.hole_id;
  const current = (id) => !disposed && host.engine.state.nodes.get(id);
  function load() {
    if (!pending) pending = library.searchIndex().finally(() => { pending = null; });
    return pending;
  }
  function find(index, nodeId, context, query = "") {
    const node = current(nodeId);
    return node ? relatedCards(index, { holeId: currentId(), node, docTitle: hole.title, ...context, query }) : [];
  }
  async function count(nodeId, context) {
    try { return find(await load(), nodeId, context).length; } catch { return 0; }
  }

  const canCompare = () => !disposed && canWrite() && !!host.provider;
  function compare(id, hit, trigger, selection) {
    const node = current(id);
    if (!node || !canCompare()) return;
    const { entry, passage } = hit;
    const topic = (selection || node.title || hole.title).slice(0, 100);
    const other = entry.title.slice(0, 100);
    const question = outputLanguage() === "en" ? `Compare “${topic}” with “${other}”` : `对比「${topic}」与「${other}」`;
    void ask(question, trigger, [{ holeId: currentId(), nodeId: id, hint: topic }, { holeId: entry.holeId, nodeId: entry.nodeId, hint: passage }]);
  }
  const suggestions = suggestionsFor({ current, load, find, navigate, compare, canCompare });
  function open(nodeId, trigger, context = { selection: "" }) {
    if (!current(nodeId) || disposed) return;
    const section = document.createElement("section");
    section.tabIndex = -1;
    section.className = "related-panel";
    section.innerHTML = `<header class="related-header"><strong>相关知识</strong><span class="related-topic"></span>
      ${iconButtonMarkup({ ariaLabel: "关闭相关知识", svgIconHtml: iconSvg("close"), dataAttrs: { action: "close" } })}</header>
      <div class="pal-input">${iconSvg("search")}<input type="search" aria-label="搜索其他文档和卡片" placeholder="搜索其他文档和卡片…" autocomplete="off"></div>
      <div class="related-results"></div><div class="related-status" role="status">正在查找…</div>`;
    section.querySelector(".related-topic").textContent = context.selection || current(nodeId).title;
    const input = section.querySelector("input");
    const list = /** @type {HTMLElement} */ (section.querySelector(".related-results"));
    const status = section.querySelector(".related-status");
    const dialog = openPaletteSection(section, { label: "相关知识", trigger, onClose: () => { panel = null; } });
    if (!dialog) return;
    panel = dialog;
    let limit = 3, hits = [], index, choosing = -1, busy = false;

    function render() {
      if (!index || !section.isConnected) return;
      const query = input.value.trim();
      hits = find(index, nodeId, context, query);
      const shown = hits.slice(0, limit);
      const scrollTop = list.scrollTop;
      const en = outputLanguage() === "en", ai = compareLabel(en);
      list.innerHTML = shown.map(({ entry, reason, passage, link, incoming }, i) => {
        const label = entry.root ? entry.doc : `${entry.doc} › ${entry.title}`;
        const description = `<span class="pal-t"><span class="pal-title">${escapeHtml(label)}</span></span>
          <span class="pal-s">${escapeHtml(passage)}</span><span class="related-reason">${escapeHtml(reason)}</span>`;
        const control = !canWrite() || incoming ? "" : link
          ? action("解除", "remove", i, { ariaLabel: `解除与${label}的关联` })
          : action("关联", "choose", i, { ariaLabel: `关联到${label}`, svgIconHtml: iconSvg("plus", { size: 12 }) });
        const contrast = canCompare() ? action(ai.label, "compare", i, { title: ai.title }) : "";
        const add = mode === "canvas" ? action(en ? "Add to canvas" : "放入画布", "place", i, { title: en ? "Add a read-only reference" : "添加只读引用" }) : "";
        return `<div class="related-row">${buttonMarkup({ bare: true, className: "related-hit pal-item", ariaLabel: `打开 ${label}`, svgIconHtml: description, dataAttrs: { action: "visit", index: i } })}${add}${contrast}${control}</div>
          ${choosing === i ? `<div class="related-types" role="group" aria-label="选择关联类型">${RELATION_TYPES.map((type) => action(type, "save", i, { dataAttrs: { type } })).join("")}
          <form><input maxlength="24" placeholder="自定义关系" aria-label="自定义关系" required>${action("确认", "custom", i)}</form></div>` : ""}`;
      }).join("");
      if (hits.length > shown.length) list.insertAdjacentHTML("beforeend", action(limit === 3 ? `查看全部 ${hits.length} 条` : `显示更多（${shown.length} / ${hits.length}）`, "more"));
      list.scrollTop = scrollTop;
      status.textContent = hits.length ? "" : query ? "没有匹配的卡片" : "暂无相关内容";
    }

    async function change(hit, type) {
      const node = current(nodeId);
      if (busy || !canWrite() || !node || hit.incoming) return;
      const label = relationLabel(type);
      if (type !== null && !label) return;
      const { entry } = hit;
      const links = relationsOf(node).filter((l) => l.holeId !== entry.holeId || l.nodeId !== entry.nodeId);
      if (label) links.push({ holeId: entry.holeId, nodeId: entry.nodeId, type: label,
        quote: context.selection.slice(0, 160), passage: hit.passage });
      busy = true;
      try {
        if (!host.patchExtension(nodeId, RELATIONS, links)) throw new Error("Card closed");
        await host.flushSave();
        library.invalidate(currentId());
        choosing = -1;
        render();
        status.textContent = label ? `已建立关联 · ${label}` : "已解除关联";
      } catch {
        status.textContent = "关联未能保存，请检查连接或刷新文档。";
      } finally { busy = false; }
    }

    input.addEventListener("input", () => {
      choosing = -1;
      limit = input.value.trim() ? PAGE_SIZE : 3;
      list.scrollTop = 0;
      render();
    });
    section.addEventListener("submit", (event) => {
      event.preventDefault();
      const custom = /** @type {HTMLInputElement} */ (section.querySelector("form input"));
      if (hits[choosing] && custom) void change(hits[choosing], custom.value);
    });
    section.addEventListener("click", (event) => {
      const button = event.target instanceof Element && /** @type {HTMLButtonElement} */ (event.target.closest("button[data-action]"));
      if (!button) return;
      const { action: name, index: offset } = button.dataset;
      const i = Number(offset), hit = hits[i];
      if (name === "close") dialog.close();
      else if (name === "more") { limit = limit === 3 ? PAGE_SIZE : limit + PAGE_SIZE; render(); }
      else if (hit && name === "place") {
        dialog.close("programmatic", { restoreFocus:false });
        void references.place(hit.entry.holeId,hit.entry.nodeId,nodeId);
      } else if (hit && name === "compare") {
        dialog.close("programmatic", { restoreFocus: false });
        compare(nodeId, hit, trigger?.isConnected ? trigger : document.body, context.selection);
      } else if (hit && name === "visit") {
        dialog.close("programmatic", { restoreFocus: false });
        navigate(hit.entry.holeId, hit.entry.nodeId, hit.page ? { passage: hit.passage, page: hit.page } : hit.passage);
      } else if (hit && name === "choose") {
        choosing = choosing === i ? -1 : i;
        render();
        const group = section.querySelector(".related-types");
        group?.scrollIntoView({ block: "nearest" });
        group?.querySelector("button")?.focus({ preventScroll: true });
      } else if (hit && name === "save") void change(hit, button.dataset.type);
      else if (hit && name === "custom") button.closest("form")?.requestSubmit();
      else if (hit && name === "remove") void change(hit, null);
    });
    section.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && event.target === input) {
        event.preventDefault();
        const first = /** @type {HTMLButtonElement} */ (list.querySelector("button.related-hit"));
        first?.click();
      }
    });
    load().then((value) => { index = value; render(); }).catch(() => { status.textContent = "加载知识库失败，请重新打开。"; });
  }
  // Saved library answers use ordinary card links. Only handle links that
  // still have a matching source record, leaving other Markdown links alone.
  function followCitation(event) {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.defaultPrevented) return;
    const link = event.target.closest?.(".doc-content a[href]");
    if (!link || link.origin !== location.origin || !link.hash.startsWith("#card=")) return;
    const node = current(link.closest("[data-node-id]")?.dataset.nodeId);
    const [card, cite] = link.hash.split("&cite=");
    const source = relationsOf(node).find(r => (r.type === "引用来源" || r.type === "检索资料") &&
      link.pathname === `/${r.holeId}` && card === `#card=${encodeURIComponent(r.nodeId)}`);
    if (!source) return;
    const target = cite === undefined ? source.passage : source.citations?.find(c => String(c.number) === cite);
    if (!target) return;
    event.preventDefault();
    event.stopPropagation();
    navigate(source.holeId, source.nodeId, target);
  }
  const side = new AbortController();
  const references = createReferences({host,store,hole,canWrite,navigate,signal:side.signal});
  document.addEventListener("click", followCitation, true);
  return { open, references, count, suggest: suggestions.mount, dispose() {
    side.abort();
    suggestions.dispose();
    document.removeEventListener("click", followCitation, true);
    disposed = true;
    panel?.close("programmatic", { restoreFocus: false });
    pending = null;
  } };
}

// Keep the original Markdown intact. An edited-away passage simply falls back
// to the existing card jump. CSS highlights never interfere with selection.
export async function revealPassage(nodeId, passage, scroller = null) {
  let body = scroller || document.querySelector(`.card[data-id="${CSS.escape(nodeId)}"] .card-body`);
  let content = body?.querySelector(".doc-content");
  if (!content || !passage) return;
  const pdf = content.classList.contains("rh-pdf");
  if (pdf) {
    if (!passage.page) return;
    body = content.querySelector(".rh-pdf-scroll");
    try { content = await revealPdfPage(content, passage.page); } catch { return; }
    if (!body || !content?.isConnected) return;
  }
  const range = passageRange(content, passage, pdf);
  if (range) {
    const box = body.getBoundingClientRect();
    const scale = box.height / /** @type {HTMLElement} */ (body).offsetHeight || 1;
    const target = range.getBoundingClientRect();
    body.scrollTop += (target.top - box.top - box.height / 3) / scale;
    if (pdf && (target.left < box.left || target.right > box.right)) body.scrollLeft += (target.left - box.left - 16) / scale;
    if (window.Highlight && CSS.highlights) {
      const mark = new Highlight(range);
      CSS.highlights.set("related-passage", mark);
      setTimeout(() => { if (CSS.highlights.get("related-passage") === mark) CSS.highlights.delete("related-passage"); }, 2400);
    }
    return true;
  }
  return false;
}

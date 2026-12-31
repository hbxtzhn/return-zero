import { iconSvg } from "../core/html/icons.js";
import { buttonMarkup, iconButtonMarkup } from "../core/html/markup.js";
import { openDialog } from "../ui/primitives/dialog.js";
import { revealPdfPage } from "../ui/pdf-view.js";
import { acquirePdfDocument } from "../ui/pdf-runtime.js";
import { resolveAssetUrl } from "../ui/renderer.js";
import { holdFullLayout } from "../ui/scroll-position.js";
import { animateScroll } from "../ui/ask-followups.js";
import { outputLanguage } from "./settings/settings.js";

const compact = text => (text || "").trim().replace(/\s+/g, " ");
const copy = (zh, en) => outputLanguage() === "zh" ? zh : en;
const entries = new WeakMap();

// Reuse the mounted PDF.js document. Ignore external actions and resolve
// only the chosen destination, including named bookmarks and page refs.
async function pdfSections(dc, source, signal) {
  const {document: pdf, release} = await acquirePdfDocument({key: source.sha256, url: resolveAssetUrl(source.asset)});
  try {
    const result = [];
    function append(items, depth) {
      for (const item of items || []) {
        if (item.dest && compact(item.title)) result.push({ title: compact(item.title), depth, async open() {
          const dest = typeof item.dest === "string" ? await pdf.getDestination(item.dest) : item.dest;
          if (!Array.isArray(dest) || dest[0] == null || !dc.isConnected) return;
          const index = Number.isInteger(dest[0]) ? dest[0] : await pdf.getPageIndex(dest[0]);
          if (!signal.aborted && dc.isConnected) await revealPdfPage(dc, index + 1);
        }});
        append(item.items, Math.min(depth + 1, 3));
      }
    }
    append(await pdf.getOutline(), 0);
    return result;
  } finally { release(); }
}

function choose(trigger, rows, signal, pane = trigger.closest(".reader-pane")) {
  const scroll = pane.querySelector(".pane-scroll");
  const label = rows[0].heading ? copy("文章目录", "Contents") : copy("PDF 书签", "PDF bookmarks");
  const layer = document.createElement("div");
  layer.className = "reading-outline-layer";
  layer.dataset.customCopy = "";
  const box = trigger.getBoundingClientRect();
  const section = document.createElement("section");
  section.className = "reading-outline";
  section.addEventListener("keydown", e => e.stopPropagation());
  section.style.left = Math.max(12, Math.min(box.left, innerWidth - 352)) + "px";
  section.style.top = box.bottom + 6 + "px";
  const boundary = scroll.getBoundingClientRect().top + 76;
  let active = 0;
  if (rows[0].heading) {
    for (const [i, row] of rows.entries()) {
      if (row.heading.getBoundingClientRect().top > boundary) break;
      active = i;
    }
  }
  const base = rows.reduce((min, row) => Math.min(min, row.depth), 3);
  section.innerHTML = `<header>${label}${iconButtonMarkup({ariaLabel: copy("关闭", "Close"),svgIconHtml:iconSvg("close")})}</header><div class="reading-sections">` +
    rows.map((row, i) => buttonMarkup({bare:true,label:row.title, dataAttrs:{index:i,depth:row.depth-base}})).join("") + "</div>";
  layer.append(section);
  document.body.append(layer);
  const first = section.querySelector(`[data-index="${active}"]`);
  if (rows[0].heading) first.setAttribute("aria-current", "location");
  trigger.setAttribute("aria-expanded", "true");
  const dialog = openDialog({dialog: section, backdrop: layer, label, trigger, initialFocus:first, onClose() {
    signal.removeEventListener("abort", dispose);
    trigger.setAttribute("aria-expanded", "false");
    layer.remove();
  }});
  function dispose() { dialog.dispose({restoreFocus:false}); }
  signal.addEventListener("abort", dispose, {once:true});
  first.scrollIntoView({block:"nearest"});
  section.addEventListener("click", event => {
    const button = event.target instanceof Element && event.target.closest("button");
    if (!button) return;
    const row = rows[Number(button.dataset.index)];
    dialog.close();
    if (!row) return;
    if (row.open) return void row.open().catch(() => {});
    const release = holdFullLayout(scroll);
    const y = scroll.scrollTop + row.heading.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 52;
    animateScroll(scroll, Math.max(0, y), event.detail ? "pointer" : "keyboard");
    setTimeout(release, 350);
  });
}

function outline(pane, rows, signal) {
  const title = pane.querySelector(".pane-title");
  const enabled = rows.length >= (rows[0]?.heading ? 3 : 1);
  pane.classList.toggle("has-outline", enabled);
  if (!enabled) {
    entries.delete(title);
    for (const attr of ["tabindex", "role", "aria-haspopup", "aria-expanded", "title"]) title.removeAttribute(attr);
    return;
  }
  if (!title.hasAttribute("data-outline-bound")) {
    title.dataset.outlineBound = "";
    title.addEventListener("click", () => {
      const list = entries.get(title);
      if (list) choose(title, list, signal);
    });
    title.addEventListener("keydown", e => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        e.stopPropagation();
        title.click();
      }
    });
  }
  entries.set(title, rows);
  title.title = copy("文章目录", "Contents");
  title.tabIndex = 0;
  title.setAttribute("role", "button");
  title.setAttribute("aria-haspopup", "dialog");
  title.setAttribute("aria-expanded", "false");
}

export function decorateReading(node, container, reader, signal) {
  const dc = container.querySelector(":scope > .doc-content");
  if (!dc) return;
  const pane = reader && container.closest(".reader-pane");
  if (pane) {
    outline(pane, [], signal);
    pane.classList.remove("show-reading-title", "reading-cjk");
  }
  if (dc.classList.contains("rh-pdf")) {
    if (pane && node.source?.source?.asset) void pdfSections(dc, node.source.source, signal).then(rows => {
      if (signal.aborted || !pane.contains(dc) || !rows.length) return;
      if (!pane.classList.contains("pdf-reader-viewport")) return outline(pane, rows, signal);
      const toolbar = document.querySelector(`#tb-document [data-pdf-node-id="${CSS.escape(node.id)}"] .rh-pdf-region-actions`);
      if (!toolbar) return;
      const label = copy("PDF 书签", "PDF bookmarks");
      toolbar.insertAdjacentHTML("beforeend", iconButtonMarkup({bare:true, className:"card-btn pdf-bookmarks", title:label, ariaLabel:label, ariaHaspopup:"dialog", svgIconHtml:iconSvg("file-text")}));
      const button = toolbar.lastElementChild;
      button.addEventListener("click", () => choose(button, rows, signal, pane));
    }).catch(() => {});
    return;
  }
  if (node.status !== "answered" || node.source?.converting) return;
  // Hiding the duplicate preserves DOM offsets, exported Markdown and anchors.
  const heading = dc.firstElementChild;
  const duplicate = heading?.nextElementSibling && heading.matches("h1,h2,h3") && compact(heading.textContent) === compact(node.title) &&
    !heading.querySelector("mark, img, code, a, .katex");
  const quote = container.querySelector(":scope > .origin-quote");
  if (quote && !quote.querySelector("img") && node.origin?.lens === "explain" && !node.origin.question && compact(quote.textContent) === "“Explain”") quote.remove();
  if (quote?.parentElement && compact(node.origin?.question) === compact(node.title) && !quote.querySelector("img") && !node.origin?.selected_text) quote.remove();
  if (quote?.parentElement) {
    if (node.origin?.question && !quote.querySelector("img")) {
      quote.classList.add("reading-quote");
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "reading-more";
      toggle.innerHTML = iconSvg("chevron", {size:12});
      toggle.setAttribute("aria-expanded","false");
      toggle.setAttribute("aria-label",copy("展开问题", "Expand question"));
      toggle.onclick = () => {
        const show = quote.classList.toggle("expanded");
        toggle.setAttribute("aria-expanded",String(show));
        toggle.setAttribute("aria-label",show ? copy("收起问题", "Collapse question") : copy("展开问题", "Expand question"));
      };
      quote.after(toggle);
      requestAnimationFrame(() => { if (quote.clientHeight && quote.scrollHeight <= quote.clientHeight + 1) toggle.remove(); });
    }
  }
  if (duplicate) heading.classList.add("reading-duplicate");
  if (!pane) return;
  const sample = (node.markdown || "").slice(0, 2500).replace(/\s/g, "");
  const cjk = (sample.match(/[\u3400-\u9fff]/g)?.length || 0) > sample.length * 0.2;
  pane.classList.toggle("reading-cjk", cjk);
  dc.classList.toggle("reading-latin", !cjk);
  pane.classList.toggle("show-reading-title", !!duplicate);
  const rows = Array.from(dc.querySelectorAll(":scope > :is(h1,h2,h3):not(.reading-duplicate)"), heading => ({
    title:compact(heading.textContent), depth:Number(heading.tagName[1]), heading,
  })).filter(row => row.title);
  outline(pane, rows, signal);
}

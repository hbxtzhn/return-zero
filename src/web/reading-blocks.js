import { iconSvg } from "../core/html/icons.js";
import { buttonMarkup, iconButtonMarkup } from "../core/html/markup.js";
import { showAskFromSelection } from "../ui/ask-followups.js";
import { copyText } from "../ui/code-copy.js";
import { openDialog } from "../ui/primitives/dialog.js";
import { charOffset } from "../ui/text-marks.js";
import { outputLanguage } from "./settings/settings.js";

const t = (zh, en) => outputLanguage() === "zh" ? zh : en;

// The original block never leaves the document. Icons contribute no text to
// its selection offsets. Only a matching code clone can create an anchor.
function expandBlock(block, trigger, dc, node, signal) {
  const code = block.matches("pre");
  const table = block.matches("table");
  const label = code ? t("代码", "Code") : table ? t("表格", "Table") : t("公式", "Formula");
  const raw = code ? block.querySelector("code")?.textContent.replace(/\n$/, "") :
    table ? Array.from(block.rows, row => Array.from(row.cells, cell => cell.innerText).join("\t")).join("\n") :
    block.querySelector('annotation[encoding="application/x-tex"]')?.textContent;
  const backdrop = document.createElement("div");
  backdrop.className = "rh-lightbox reading-viewer";
  backdrop.dataset.customCopy = "";
  const dialog = document.createElement("section");
  dialog.addEventListener("keydown", e => e.stopPropagation());
  const buttons = (code ? buttonMarkup({label:t("自动换行", "Wrap lines"), dataAttrs:{wrap:""}, aria:{pressed:"false"}}) : "") +
    (raw != null ? buttonMarkup({label: !code && !table ? t("复制 LaTeX", "Copy LaTeX") : t("复制", "Copy"),dataAttrs:{copy:""}}) : "") +
    iconButtonMarkup({ariaLabel:t("关闭", "Close"),svgIconHtml:iconSvg("close"),dataAttrs:{close:""}});
  dialog.innerHTML = `<header><strong>${label}</strong>${buttons}</header>`;
  const body = document.createElement("div");
  body.className = "reading-block-content md";
  body.tabIndex = 0;
  body.style.fontSize = getComputedStyle(dc).fontSize;
  const clone = block.cloneNode(true);
  clone.removeAttribute("id");
  for (const el of clone.querySelectorAll("[id]")) el.removeAttribute("id");
  for (const button of clone.querySelectorAll("button")) button.remove();
  for (const mark of clone.querySelectorAll("mark[data-child]")) mark.replaceWith(...mark.childNodes);
  body.append(clone);
  dialog.append(body);
  backdrop.append(dialog);
  document.body.append(backdrop);
  const handle = openDialog({dialog, backdrop, label, trigger, initialFocus:body, onClose() {
    signal.removeEventListener("abort", close);
    document.removeEventListener("selectionchange", queue);
    clearTimeout(timer);
    backdrop.remove();
  }});
  function close() { handle.close(); }
  let timer;
  signal.addEventListener("abort", close, {once:true});
  dialog.querySelector("[data-close]").addEventListener("click", close);
  const wrapButton = dialog.querySelector("[data-wrap]");
  wrapButton?.addEventListener("click", () => {
    const wrapped = body.classList.toggle("wrap-lines");
    wrapButton.setAttribute("aria-pressed", String(wrapped));
  });
  const button = dialog.querySelector("[data-copy]");
  const original = button?.textContent;
  button?.addEventListener("click", async () => {
    try {
      await copyText(raw);
      button.textContent = t("已复制", "Copied");
    } catch { button.textContent = t("复制失败", "Copy failed"); }
    setTimeout(() => { button.textContent = original; }, 1200);
  });
  function queue() {
    clearTimeout(timer);
    timer = setTimeout(ask, 140);
  }
  function ask() {
    clearTimeout(timer);
    const selection = window.getSelection();
    if (!selection?.rangeCount || selection.isCollapsed || !selection.toString().trim() || !block.isConnected ||
        !dc.contains(block) || block.textContent !== clone.textContent || document.querySelector("#ask.visible")) return;
    const range = selection.getRangeAt(0).cloneRange();
    if (!clone.contains(range.commonAncestorContainer)) return;
    const base = charOffset(dc, block, 0);
    const start = base + charOffset(clone, range.startContainer, range.startOffset);
    const end = base + charOffset(clone, range.endContainer, range.endOffset);
    if (dc.textContent.slice(start, end) !== range.toString()) return;
    showAskFromSelection({parentId:node.id, selectedText:range.toString(), mdStart:start, mdEnd:end, range,
      anchorRectEl:{contextElement:clone, getBoundingClientRect:() => range.getBoundingClientRect()}, closePreview:close});
  }
  if (code) {
    body.addEventListener("mouseup", ask);
    if (matchMedia("(pointer: coarse)").matches) document.addEventListener("selectionchange", queue);
  }
}

export function mountReadingBlocks(node, dc, signal) {
  if (node.status !== "answered" || !dc?.classList.contains("md")) return;
  for (const block of dc.querySelectorAll("pre, table, .katex-display")) {
    if (block.closest(".reading-block, .viz, .structured-note") || block.matches("pre:not(:has(code))")) continue;
    const code = block.matches("pre");
    const wrap = code && block.parentElement.classList.contains("code-block") ? block.parentElement : document.createElement("div");
    if (!wrap.contains(block)) {
      block.before(wrap);
      wrap.append(block);
    }
    wrap.classList.add("reading-block");
    const label = code ? t("展开代码", "Expand code") : block.matches("table") ? t("展开表格", "Expand table") : t("展开公式", "Expand formula");
    wrap.insertAdjacentHTML("beforeend", iconButtonMarkup({bare:true,className:"reading-expand",svgIconHtml:iconSvg("expand", {size:14}),ariaLabel:label,title:label}));
    const button = wrap.lastElementChild;
    button.addEventListener("pointerdown", e => e.stopPropagation());
    button.addEventListener("dblclick", e => e.stopPropagation());
    button.addEventListener("click", e => {
      e.stopPropagation();
      expandBlock(block, button, dc, node, signal);
    });
  }
}

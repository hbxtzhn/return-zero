import { extractNodeAssetRefs } from "../../core/assets.js";
import { normalizePdfExtension } from "../../core/pdf-shared.js";
import { renderReferenceMarkdown } from "../../ui/renderer.js";
import { mountVisuals, releaseVisualSurface } from "../../ui/visuals.js";
import { mountCodeCopy } from "../../ui/code-copy.js";
import { assetUrl } from "../store/asset-url.js";

// Read-only references own their blob URLs and visual caches. Never bind
// their content to the primary canvas's editing, selection or progress hooks.
export async function renderReference({ node, holeId, store, content, assets, surface, live, t }) {
  const pdf = node.extensions?.pdf && normalizePdfExtension(node);
  if (pdf && !pdf.converted) {
    let page;
    for (const line of pdf.lines || []) {
      if (line.p !== page) {
        page = line.p;
        const label = document.createElement("h3");
        label.textContent = t(`第 ${page} 页`, `Page ${page}`);
        content.append(label);
      }
      content.append(node.markdown.slice(line.s, line.e) + " ");
    }
    if (!content.textContent) content.textContent = t("这份 PDF 没有可读取的文本层。", "This PDF has no text layer.");
    return t("PDF 文字版", "PDF text");
  }
  const refs = extractNodeAssetRefs({ markdown: node.markdown });
  let missing = false;
  for (const name of refs) {
    const blob = await store.getAsset(holeId, name).catch(() => null);
    const url = blob && await assetUrl(name, blob);
    if (!live()) {
      if (url) URL.revokeObjectURL(url);
      return "";
    }
    if (url) assets.set(name, url);
    else missing = true;
  }
  content.innerHTML = renderReferenceMarkdown(node, assets);
  for (const link of content.querySelectorAll("a")) {
    link.target = "_blank";
    link.rel = "noopener noreferrer";
  }
  for (const block of content.querySelectorAll('.viz:not([data-viz="mermaid"])')) {
    block.textContent = t("请在原文中查看交互内容。", "Open the original for interactive content.");
    block.classList.remove("viz");
  }
  mountVisuals(content, surface);
  mountCodeCopy(content);
  return missing ? t("部分图片未加载", "Some images unavailable") : "";
}

// Late images and diagrams can clamp scrollTop against a short placeholder.
// Retry as content grows, but never fight a reader who has taken control.
export function restoreReferenceScroll(body, content, top) {
  if (!(top > 0) || !Number.isFinite(top)) return null;
  body.scrollTop = top;
  if (body.scrollTop + 1 >= top) return null;
  const lifetime = new AbortController();
  const observer = new ResizeObserver(() => {
    if (lifetime.signal.aborted) return;
    body.scrollTop = top;
    if (body.scrollTop + 1 >= top) stop();
  });
  function stop() {
    observer.disconnect();
    lifetime.abort();
  }
  for (const event of ["wheel", "pointerdown", "keydown"]) {
    body.addEventListener(event, stop, { passive: true, signal: lifetime.signal });
  }
  observer.observe(content);
  observer.observe(body);
  return { stop, get pending() { return !lifetime.signal.aborted; } };
}

export function releaseReference(assets, surface) {
  for (const url of assets.values()) URL.revokeObjectURL(url);
  assets.clear();
  releaseVisualSurface(surface);
}

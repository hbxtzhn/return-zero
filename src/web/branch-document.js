import { buttonMarkup } from "../core/html/markup.js";
import styles from "../ui/hosts/live/branch-document-style.js";
import { openPaletteSection } from "../ui/palette.js";
import { branchDocument, saveBranch } from "./branch-copy.js";
import { outputLanguage } from "./settings/settings.js";

export function openBranchDialog({ host, store, id, trigger, canWrite, server = false, startHole }) {
  const node = host.state.nodes.get(id);
  if (!node?.parent_id) return;
  const en = outputLanguage() === "en";
  const label = en ? "Copy to new document" : "复制为新文档";
  const form = document.createElement("form");
  form.className = "branch-document";
  form.innerHTML = `<strong>${label}</strong>
    <label>${en ? "Document title" : "文档标题"}<input name="title" type="text" required maxlength="160" autocomplete="off"></label>
    <label><input type="checkbox" name="children" checked> ${en ? "Include sub-branches" : "包含子分支"}</label>
    <span role="status"></span><div class="unlock-foot">
    ${buttonMarkup({ bare: true, className: "composer-ghost", label: en ? "Cancel" : "取消", dataAttrs: { cancel: true } })}
    ${buttonMarkup({ bare: true, className: "web-primary", label: server ? (en ? "Create and publish" : "创建并公开") : (en ? "Create document" : "创建文档"), dataAttrs: { create: true } })}</div>`;
  const sheet = document.createElement("style");
  sheet.textContent = styles;
  form.prepend(sheet);
  const title = /** @type {HTMLInputElement} */ (form.querySelector('input[type="text"]'));
  const children = /** @type {HTMLInputElement} */ (form.querySelector('[name="children"]'));
  const submit = /** @type {HTMLButtonElement} */ (form.querySelector("[data-create]"));
  const status = form.querySelector("[role=status]");
  title.value = (node.title || node.origin?.question || host.title || "").slice(0, 160);
  submit.type = "submit";
  const dialog = openPaletteSection(form, { label, trigger, onClose() {} });
  if (!dialog) return;
  title.focus();
  title.select();
  form.querySelector("[data-cancel]").addEventListener("click", () => dialog.close());
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (submit.disabled || !canWrite()) return;
    if (!title.value.trim()) { title.value = ""; title.reportValidity(); return; }
    submit.disabled = true;
    status.textContent = en ? "Copying…" : "正在复制…";
    try {
      const source = host.engine.toHole();
      if (host.store.documentId) source.hole_id = host.store.documentId;
      const copy = branchDocument(source, id, title.value, children.checked);
      await saveBranch(store, source, copy, () => canWrite() && form.isConnected);
      if (!canWrite() || !form.isConnected) return;
      dialog.close("programmatic", { restoreFocus: false });
      await startHole(copy);
    } catch (error) {
      status.textContent = error.message === "pending_branch"
        ? (en ? "Wait for the branch to finish generating." : "请等待分支生成完成后再复制。")
        : (en ? "Could not copy the branch. Check attachments and storage." : "复制失败，请检查附件和存储状态。");
      submit.disabled = false;
    }
  };
}

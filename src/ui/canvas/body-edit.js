import { isNoteNode } from "../../core/hole/ask.js";
import { reanchorChildren } from "../../core/hole/reanchor.js";
import { buttonMarkup } from "../../core/html/markup.js";
import { childrenOf, closed, flashHint, frozen, postBrowserEvent, viewOnly } from "../core.js";
import { isCommandEnter } from "../input-intent.js";
import { createCleanupScope } from "../kit/scope.js";
import { refreshNodeHtml } from "../renderer.js";
import { cardButton } from "./card-composer.js";
import { fillBody } from "./document.js";
import { scheduleEdges } from "./edges.js";
import { layoutNode } from "./gestures.js";

/*
 * Editing an answered document's own text. The card body becomes its Markdown
 * source in place, with the same flush footer every note editor wears:
 * Cancel (Esc) and Save (⌘/Ctrl+Enter). Saving re-renders the card and finds
 * each branch's quoted words again, so the marks follow the text they were
 * asked about; a branch whose words were deleted keeps its card and edge.
 */

export function canEditBody(node) {
  if (!node || node._ephemeral || frozen || closed || viewOnly) return false;
  if (node.status !== "answered" || isNoteNode(node) || node._noteEditor || node._bodyEditor) return false;
  // A PDF shown as its pages has no Markdown of its own to edit.
  if (node.source && (!node.source.converted || node.source.converting)) return false;
  return !!node.bodyEl;
}

export function startBodyEditing(node) {
  if (!canEditBody(node)) return;
  const original = String(node.markdown || "");
  const scope = createCleanupScope();
  const body = node.bodyEl;
  const editor = document.createElement("textarea");
  editor.className = "body-editor";
  editor.value = original;
  editor.spellcheck = false;
  editor.setAttribute("aria-label", "编辑正文（Markdown）");
  const actions = cardButton(
    '<div class="ask-actions note-edit-actions body-edit-actions has-draft"><div class="commit-actions">' +
      buttonMarkup({
        bare: true,
        className: "ask-commit",
        dataAttrs: { commit: "cancel" },
        title: "取消（Esc）",
        label: "取消 ",
        labelClass: "ask-commit-label",
        kbdHint: "esc",
      }) +
      buttonMarkup({
        bare: true,
        className: "ask-commit",
        dataAttrs: { commit: "save" },
        title: "保存（Ctrl/⌘+Enter）",
        label: "保存 ",
        labelClass: "ask-commit-label",
        kbdHint: "⌘↵",
      }) +
      "</div></div>",
  );
  const scrollTop = body.scrollTop;
  const previous = Array.from(body.childNodes);
  previous.forEach(function (child) {
    if (child instanceof HTMLElement) child.hidden = true;
  });
  body.append(editor, actions);
  node._bodyEditor = editor;
  node.el.classList.add("body-editing");
  let settled = false;

  function stop() {
    scope.dispose();
    editor.remove();
    actions.remove();
    previous.forEach(function (child) {
      if (child instanceof HTMLElement) child.hidden = false;
    });
    node._bodyEditor = null;
    node.el.classList.remove("body-editing");
  }
  function finish(kind) {
    if (settled) return;
    settled = true;
    const markdown = editor.value;
    stop();
    if (kind === "save" && markdown.trim() && markdown !== original) saveBody(node, markdown);
    else if (kind === "save" && !markdown.trim()) flashHint("正文不能为空，已保留原文。");
    layoutNode(node);
    // The editor scrolled the body to its caret; the read surface returns to
    // where it was read, and the edges re-measure the marks once it has.
    body.scrollTop = scrollTop;
    scheduleEdges();
    requestAnimationFrame(scheduleEdges);
    node.moreBtn?.focus({ preventScroll: true });
  }
  scope.listen(editor, "keydown", function (e) {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      finish("cancel");
    } else if (isCommandEnter(e) && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      e.stopPropagation();
      finish("save");
    }
  });
  // The textarea scrolls itself; the canvas must not read its wheel as a pan.
  scope.listen(editor, "wheel", function (e) {
    e.stopPropagation();
  });
  scope.listen(actions, "pointerdown", function (e) {
    if (e.target.closest && e.target.closest("button")) e.preventDefault();
  });
  scope.listen(actions, "click", function (e) {
    const button = e.target.closest && e.target.closest("[data-commit]");
    if (!button) return;
    e.stopPropagation();
    finish(button.getAttribute("data-commit") === "save" ? "save" : "cancel");
  });
  editor.focus({ preventScroll: true });
  editor.setSelectionRange(0, 0);
}

/** Commit new Markdown: render it, re-find every branch's words, persist both. */
export function saveBody(node, markdown) {
  if (node.markdown !== markdown && node.extensions?.study?.references) {
    const { references: _old, ...study } = node.extensions.study;
    node.extensions = { ...node.extensions, study };
  }
  node.markdown = markdown;
  refreshNodeHtml(node);
  // Render once to learn the new text exactly as marks address it…
  fillBody(node);
  const dc = node.bodyEl && node.bodyEl.querySelector(".doc-content");
  const text = dc ? dc.textContent || "" : "";
  const kids = childrenOf(node.id);
  const anchors = reanchorChildren(text, kids);
  let lost = 0;
  kids.forEach(function (kid) {
    if (!Object.prototype.hasOwnProperty.call(anchors, kid.id)) return;
    const next = anchors[kid.id];
    if (!next) lost++;
    kid.origin = Object.assign({}, kid.origin, { anchor: next });
  });
  // …then again so the marks sit on the words they now belong to.
  if (Object.keys(anchors).length) fillBody(node);
  scheduleEdges();
  postBrowserEvent({ type: "node_markdown", node_id: node.id, markdown: markdown, anchors: anchors });
  flashHint(lost ? "已保存正文。" + lost + " 个分支的原文已删除，标记已移除。" : "已保存正文。");
}

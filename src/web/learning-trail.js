import { isNoteNode } from "../core/hole/ask.js";
import { lineageNodesFromMap } from "../core/hole/tree.js";
import { iconSvg } from "../core/html/icons.js";
import { buttonMarkup, iconButtonMarkup } from "../core/html/markup.js";
import { whenViewAnimationSettled } from "../ui/canvas/camera.js";
import { toggleCollapse } from "../ui/canvas/fold.js";
import { childrenOf, goToNode, nodes, playLandingCue, setCurrentNodeId } from "../ui/core.js";
import { openPaletteSection } from "../ui/palette.js";
import { jumpToOrigin, readerScroller } from "../ui/reader.js";
import { holdFullLayout } from "../ui/scroll-position.js";

const action = (label, name, title = label) => buttonMarkup({ label, title, dataAttrs: { step: name } });
const available = n => n && !n._pendingDelete && !isNoteNode(n);
const surface = (node, reader) => reader ? readerScroller(node.id) : node.bodyEl;

export function createTrail() {
  let intent = 0;
  async function visit(from, target, reader, { origin = false } = {}) {
    if (!available(target) || target === from) return;
    const turn = ++intent;
    if (!reader) {
      if (target.collapsed) toggleCollapse(target);
      setCurrentNodeId(target.id);
    }
    if (reader && origin) jumpToOrigin(from, "keyboard");
    else goToNode(target, "keyboard");
    if (!reader) await whenViewAnimationSettled();
    if (intent !== turn || nodes[target.id] !== target) return;
    const body = surface(target, reader);
    if (!body) return;
    if (reader || !origin) return;
    const marks = body.querySelectorAll(`:is(mark,.rh-pdf-mark)[data-child="${CSS.escape(from.id)}"]`);
    const mark = marks[0];
    if (!mark) return;
    const scroll = mark.closest(".rh-pdf-scroll") || body;
    // Offscreen paragraphs may still have placeholder heights. Measure and
    // scroll under the same full-layout hold, including the source mark.
    const release = holdFullLayout(scroll);
    const box = scroll.getBoundingClientRect();
    const scale = box.height / scroll.offsetHeight || 1;
    const offset = (mark.getBoundingClientRect().top - box.top - box.height * 0.38) / scale;
    scroll.scrollTop = Math.max(0, scroll.scrollTop + offset);
    release();
    for (const part of marks) playLandingCue(part, "mark-flash");
  }
  function choose(node, reader, trigger, en) {
    const title = en ? "Learning path" : "学习路径";
    const path = lineageNodesFromMap(nodes, node.id).filter(available);
    const siblings = childrenOf(node.parent_id).filter(n => n !== node && available(n));
    const choices = [...path, ...siblings];
    const section = document.createElement("section");
    section.tabIndex = -1;
    section.className = "related-panel";
    section.setAttribute("data-custom-copy", "");
    section.innerHTML = `<header class="related-header"><strong>${title}</strong>${iconButtonMarkup({ ariaLabel: en ? "Close" : "关闭", svgIconHtml: iconSvg("close") })}</header>
      <div class="related-results learn-choices">${choices.map((entry, i) => {
        const heading = i === path.length ? `<strong>${en ? "Sibling branches" : "同级分支"}</strong>` : "";
        const prefix = i < path.length ? `${i + 1}. ` : "";
        return heading + buttonMarkup({ label: prefix + (entry.title || entry.origin?.question || "…"), disabled: entry === node, dataAttrs: { step: i } });
      }).join("")}</div>`;
    const dialog = openPaletteSection(section, { label: title, trigger, onClose() {} });
    section.addEventListener("click", event => {
      const button = /** @type {Element} */ (event.target).closest("button");
      if (!button) return;
      const target = choices[Number(button.dataset.step)];
      dialog?.close("programmatic", { restoreFocus: !target });
      if (target && nodes[target.id] === target) void visit(node, target, reader);
    });
  }
  function mount(node, container, reader, en) {
    if (reader) return;
    const parent = nodes[node.parent_id];
    if (node.extensions?.github?.path || !available(parent)) return;
    const nav = document.createElement("nav");
    nav.className = "learn-trail";
    nav.setAttribute("data-custom-copy", "");
    nav.setAttribute("aria-label", en ? "Learning path" : "学习路径");
    const trail = lineageNodesFromMap(nodes, parent.id);
    const root = trail[0];
    nav.innerHTML = (root !== parent ? action(root.title || "…", "root") + "<span>›</span>" : "") +
      action(parent.title || "…", node.origin?.anchor ? "origin" : "parent") + action(en ? "Learning path" : "学习路径", "path");
    nav.addEventListener("click", event => {
      const button = /** @type {Element} */ (event.target).closest("button");
      if (!button || !container.isConnected) return;
      event.stopPropagation();
      const name = button.dataset.step;
      if (name === "path") return choose(node, reader, button, en);
      const target = name === "root" ? root : parent;
      void visit(node, target, reader, { origin: name === "origin" });
    });
    container.prepend(nav);
  }
  return { visit, mount };
}

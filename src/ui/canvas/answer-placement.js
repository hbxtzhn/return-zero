import { DEFAULT_CHILD, TREE_PARENT_GAP } from "../../core/layout.js";
import { mode, nodes, view } from "../core.js";
import { cardBox, freeTop, obstacles } from "./arrange.js";
import { animateView, screenToWorld, visibleCanvasRect } from "./camera.js";

export function notePosition(parent, note) {
  if (note.origin?.anchor) return answerPosition(parent);
  const { w, h } = note.size;
  const box = cardBox(parent);
  const x = box.x + (box.w - w) / 2;
  return { x, y: freeTop(x, box.y + box.h + TREE_PARENT_GAP, w, h, obstacles(new Set())) };
}

// Keep existing cards where the reader left them. Try the outward side first
// and compare free space above and below the question on both sides.
export function answerPosition(parent, range) {
  const source = parent.position;
  const rect = mode === "canvas" && range?.getBoundingClientRect();
  const { w, h } = DEFAULT_CHILD;
  // A follow-up starts at the bottom of the source, whereas a selection starts
  // on the highlighted line. Keep the two cards aligned when both are short.
  const target = rect?.height
    ? Math.round(screenToWorld(0, rect.top).y - 52)
    : source.y + Math.max(0, cardBox(parent).h - h / 2);
  const previous = nodes[parent.parent_id];
  const side = previous && previous.position.x > source.x ? -1 : 1;
  const boxes = obstacles(new Set());
  let best,
    cost = Infinity;
  for (const direction of [side, -side]) {
    const x = source.x + (direction > 0 ? parent.size.w + TREE_PARENT_GAP : -w - TREE_PARENT_GAP);
    const y = freeTop(x, target, w, h, boxes);
    const distance = Math.abs(y - target) + (previous && direction !== side ? h : 0);
    if (distance < cost) {
      best = { x, y };
      cost = distance;
    }
  }
  return best;
}

// Frame the answer's opening once. Include the source where it fits. When a
// phone cannot show both, align the answer's leading edge without zooming.
export function revealAnswer(parent, child) {
  if (mode !== "canvas" || !child.el) return;
  const v = visibleCanvasRect();
  const { x, y } = child.position;
  const left = view.x + x * view.scale,
    top = view.y + y * view.scale;
  const width = Math.min(v.width - 32, child.size.w * view.scale);
  const height = Math.min(v.height - 48, 320 * view.scale);
  let dx = Math.max(v.left + 16 - left, Math.min(0, v.right - 16 - left - width));
  const dy = Math.max(v.top + 28 - top, Math.min(0, v.bottom - 20 - top - height));
  const source = view.x + parent.position.x * view.scale;
  if ((child.size.w + parent.size.w + TREE_PARENT_GAP) * view.scale <= v.width - 32) {
    dx = Math.max(v.left + 16 - source, Math.min(dx, v.right - 16 - source - parent.size.w * view.scale));
  }
  if (dx || dy) animateView(view.x + dx, view.y + dy, view.scale, { source: "pointer", duration: 190 });
}

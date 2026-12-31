import { closed, frozen, mode, nodes, rootId, viewOnly } from "../core.js";
import { scheduleNodeEdges } from "./edges.js";
import { r } from "./runtime.js";
import { persistCanvasExtension } from "./shared.js";

export const MIN_AUTO_ROOT_H = 170;

export function isAutoHeightRoot(n) {
  return n.id === rootId && !!(n.view && n.view.autoHeight) && !n.source;
}

export function dropAutoHeight(n) {
  n.view = Object.assign({}, n.view);
  delete n.view.autoHeight;
}

function canSettleAutoRoot(n) {
  return (
    !frozen &&
    !viewOnly &&
    !closed &&
    !document.hidden &&
    mode === "canvas" &&
    !!n &&
    nodes[n.id] === n &&
    isAutoHeightRoot(n) &&
    n.status === "answered" &&
    !n.collapsed &&
    !n._rsz &&
    n.el &&
    n.el.isConnected
  );
}

// Send size immediately before clearing autoHeight so another device or reload
// can never observe autoHeight=false paired with the old default 580px height.
export function persistSizeThenClearAuto(node) {
  const req = r.lifecycle.hooks.persistNode(node, true);
  if (!req) return;
  const clear = function (res) {
    if (closed || viewOnly || frozen || nodes[node.id] !== node || res === null || (res && res.ok === false)) return;
    persistCanvasExtension(node);
  };
  if (typeof req.then === "function") req.then(clear, function () {});
  else clear(req);
}

export function scheduleAutoRootSettle(node, applyLayout) {
  if (!canSettleAutoRoot(node) || node._ahs) return;
  node._ahs = 1;
  const measure = function () {
    requestAnimationFrame(function () {
      node._ahs = 0;
      if (!canSettleAutoRoot(node)) return;
      const cl = node.el.classList;
      let h = 0;
      cl.add("place-exact");
      try {
        h = node.el.offsetHeight;
      } finally {
        cl.remove("place-exact");
      }
      if (h > 0) {
        node.size.h = Math.min(node.size.h, Math.max(MIN_AUTO_ROOT_H, h));
        dropAutoHeight(node);
        applyLayout(node);
        scheduleNodeEdges(node);
        persistSizeThenClearAuto(node);
      }
    });
  };
  const run = function () {
    if (!node.el) return measure();
    // Server images can start after window.load. Only unsized ones can change the saved height.
    const pending = Array.from(
      /** @type {NodeListOf<HTMLImageElement>} */ (node.el.querySelectorAll('img[src^="/api/holes/"]:not([width])')),
    ).filter((img) => !img.complete);
    const fonts = document.fonts && document.fonts.ready;
    if (pending.length) Promise.allSettled([fonts, ...pending.map((img) => img.decode())]).then(measure);
    else if (fonts && typeof fonts.then === "function") fonts.then(measure, measure);
    else measure();
  };
  if (document.readyState === "complete") run();
  else window.addEventListener("load", run, { once: true });
}

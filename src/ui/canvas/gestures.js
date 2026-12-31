import { isNoteNode } from "../../core/hole/ask.js";
import { DEFAULT_STANDALONE_NOTE } from "../../core/layout.js";
import { MAX_FS, MIN_FS, normalizeFontScale, rootId, setNodeFontScale, setViewAdjusted, view } from "../core.js";
import { createEdgeScroller } from "../edge-scroll.js";
import {
  dropAutoHeight,
  isAutoHeightRoot,
  MIN_AUTO_ROOT_H,
  persistSizeThenClearAuto,
  scheduleAutoRootSettle,
} from "./auto-height.js";
import { applyTransform, cancelViewAnimation, screenToWorld, visibleCanvasRect } from "./camera.js";
import { drawEdges, scheduleNodeEdges } from "./edges.js";
import { translateStoredStackPositions, windowBranch } from "./fold.js";
import { r } from "./runtime.js";
import { canvasCard, nodePin, syncNodePinPresentation } from "./shared.js";

export function settleAutoHeightRoot(node) {
  scheduleAutoRootSettle(node, layoutNode);
}

export function layoutNode(node) {
  const el = canvasCard(node);
  const s = el.style;
  s.left = node.position.x + "px";
  s.top = node.position.y + "px";
  s.width = node.size.w + "px";
  if (!node.collapsed) {
    // Branch cards and new autoHeight roots use their saved/default height as
    // a ceiling, not a floor. Legacy roots and placed notes stay fixed.
    const note = isNoteNode(node) && node.parent_id == null;
    const auto = isAutoHeightRoot(node);
    if ((node.id === rootId && !auto) || (note && !node._ephemeral)) {
      s.height = node.size.h + "px";
      s.minHeight = s.maxHeight = "";
    } else {
      s.height = "auto";
      s.minHeight = auto ? MIN_AUTO_ROOT_H + "px" : note ? DEFAULT_STANDALONE_NOTE.h + "px" : "";
      s.maxHeight = node.size.h + "px";
    }
  }
  syncNodePinPresentation(node);
}

// Shared pointer-gesture wiring: cleans up on pointerup AND pointercancel/
// lostpointercapture, so an interrupted gesture (touch cancel, window blur)
// never leaves move listeners or drag state stuck.
export function onPointerGesture(handle, onDown, onMove, onUp, scope) {
  function pointerDown(e) {
    if (!onDown(e)) return;
    try {
      handle.setPointerCapture(e.pointerId);
    } catch (_e) {}
    function move(ev) {
      if (ev.pointerId === e.pointerId) onMove(ev);
    }
    function finish(commit) {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", done);
      handle.removeEventListener("pointercancel", cancel);
      handle.removeEventListener("lostpointercapture", cancel);
      r.activePointerGestures.delete(cancel);
      try {
        handle.releasePointerCapture(e.pointerId);
      } catch (_e) {}
      // onUp runs on every ending, interrupted or not, and is told which it
      // was. A gesture torn down by a pinch takeover has still left the world
      // changed, and whatever it started — a running edge scroll, a grabbing
      // cursor — has to be shut down on that path too, not only on a clean up.
      onUp(commit);
    }
    function done(ev) {
      if (ev.pointerId === e.pointerId) finish(true);
    }
    function cancel(ev) {
      if (!ev || ev.pointerId === e.pointerId) finish(false);
    }
    r.activePointerGestures.add(cancel);
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", done);
    handle.addEventListener("pointercancel", cancel);
    handle.addEventListener("lostpointercapture", cancel);
  }
  if (scope) scope.listen(handle, "pointerdown", pointerDown);
  else handle.addEventListener("pointerdown", pointerDown);
}

// The head carries the card's own gestures — drag it, double-click to open — but it also
// holds the controls, and a pointer that lands on one of those is operating the control,
// not the card. Every head gesture owes that distinction the same answer.
export function onCardControl(e) {
  return !!e.target.closest(".card-btn, [contenteditable]");
}

// A card gesture that can outrun the viewport. Two rules make that work:
//
// The grab is anchored in world coordinates, not as a running screen delta,
// so the card is re-derived from wherever the pointer currently points into
// the world. That is what lets the camera move mid-gesture at all — a screen
// delta would slide the card out from under the cursor by exactly the pan.
//
// And every camera step re-runs that derivation from the *unchanged* pointer,
// so while the canvas scrolls the card keeps travelling with the cursor.
export function enableCardGesture(node, handle, opts) {
  let grabX,
    grabY,
    lastX,
    lastY,
    free = false,
    moving = false,
    scroller = null,
    affected = [node];
  function place() {
    const w = screenToWorld(lastX, lastY);
    affected = opts.apply(node, w.x - grabX, w.y - grabY, free) || [node];
    for (let i = 0; i < affected.length; i++) {
      layoutNode(affected[i]);
      scheduleNodeEdges(affected[i]);
    }
  }
  // A stationary pointer won't send another move when snapping is toggled.
  function modifier(ev) {
    const next = ev.ctrlKey || ev.metaKey;
    if (next === free) return;
    free = next;
    place();
  }
  onPointerGesture(
    handle,
    function (e) {
      if (scroller || e.button !== 0 || !opts.accept(e)) return false;
      affected = [node];
      e.preventDefault();
      if (opts.stopPropagation) e.stopPropagation();
      r.lifecycle.hooks.hideAsk();
      const w = screenToWorld(e.clientX, e.clientY);
      const anchor = opts.anchor(node);
      grabX = w.x - anchor.x;
      grabY = w.y - anchor.y;
      lastX = e.clientX;
      lastY = e.clientY;
      scroller = createEdgeScroller(visibleCanvasRect, function (dx, dy) {
        cancelViewAnimation(); // an in-flight glide would fight the drag
        setViewAdjusted(true);
        view.x += dx;
        view.y += dy;
        applyTransform();
        place();
      });
      return true;
    },
    function (ev) {
      if (!moving) {
        moving = true;
        window.addEventListener("keydown", modifier, true);
        window.addEventListener("keyup", modifier, true);
      }
      free = ev.ctrlKey || ev.metaKey;
      lastX = ev.clientX;
      lastY = ev.clientY;
      place();
      if (scroller) scroller.update(lastX, lastY);
    },
    function (ok) {
      moving = false;
      window.removeEventListener("keydown", modifier, true);
      window.removeEventListener("keyup", modifier, true);
      if (scroller) scroller.stop();
      scroller = null;
      drawEdges();
      if (opts.commit) opts.commit(affected, ok);
      else r.lifecycle.hooks.persistNode(node);
    },
  );
}

export function enableDrag(node, handle) {
  let moveBranch = false,
    snap;
  let targets = [node];
  let origins = [];
  let primaryOrigin = { x: node.position.x, y: node.position.y };
  enableCardGesture(node, handle, {
    accept: function (e) {
      moveBranch = e.shiftKey;
      return !nodePin(node) && !onCardControl(e);
    },
    anchor: function (n) {
      targets = moveBranch ? windowBranch(n) : [n];
      snap = r.lifecycle.hooks.related?.references?.snap(
        n.el,
        targets.map((target) => target.el),
      );
      origins = targets.map(function (current) {
        return { node: current, x: current.position.x, y: current.position.y };
      });
      primaryOrigin = { x: n.position.x, y: n.position.y };
      return primaryOrigin;
    },
    apply: function (_n, x, y, free) {
      const offset = snap?.adjust(x, y, free);
      const dx = x - primaryOrigin.x + (offset?.dx || 0),
        dy = y - primaryOrigin.y + (offset?.dy || 0);
      for (let i = 0; i < origins.length; i++) {
        origins[i].node.position.x = origins[i].x + dx;
        origins[i].node.position.y = origins[i].y + dy;
      }
      return targets;
    },
    commit: function (moved) {
      snap?.end();
      translateStoredStackPositions(origins);
      if (moved.length > 1) r.lifecycle.hooks.persistNodesBulk(moved);
      else r.lifecycle.hooks.persistNode(node);
    },
  });
}

export function enableResize(node, handle) {
  let original, hadAuto, moved, fontChanged, snap;
  handle.title = "Resize";
  enableCardGesture(node, handle, {
    stopPropagation: true,
    accept: function (e) {
      if (nodePin(node)) return false;
      const auto = isAutoHeightRoot(node);
      const pdf = node.extensions && node.extensions.pdf;
      original = {
        w: node.size.w,
        h: node.size.h,
        sh: auto && node.el ? Math.max(MIN_AUTO_ROOT_H, node.el.offsetHeight) : node.size.h,
        font: normalizeFontScale(node.font_scale || 1),
        alt: e.altKey && !node.collapsed && (!pdf || pdf.converted),
      };
      hadAuto = auto;
      moved = 0;
      fontChanged = 0;
      node._rsz = 1;
      return true;
    },
    anchor: function (n) {
      snap = original.alt ? null : r.lifecycle.hooks.related?.references?.snap(n.el, [n.el], true);
      return { x: n.position.x + n.size.w, y: n.position.y + original.sh };
    },
    apply: function (n, x, y, free) {
      const offset = snap?.adjust(x, y, free);
      const width = x - n.position.x + (offset?.dx || 0),
        height = y - n.position.y + (offset?.dy || 0);
      if (hadAuto && n.view && n.view.autoHeight) dropAutoHeight(n);
      if (original.alt) {
        const w = original.w,
          h = hadAuto ? original.sh : original.h,
          font = original.font;
        // Project the pointer onto the original diagonal in world coordinates.
        const ratio = (width * w + height * h) / (w * w + h * h);
        const scale = Math.min(MAX_FS / font, Math.max(MIN_FS / font, 240 / w, 160 / h, ratio));
        n.size.w = w * scale;
        n.size.h = h * scale;
        const next = normalizeFontScale(font * scale);
        if (next !== n.font_scale) {
          setNodeFontScale(n, next, false);
          fontChanged = 1;
        }
      } else {
        n.size.w = Math.max(240, width);
        n.size.h = Math.max(160, height);
      }
      moved = n.size.w !== original.w || n.size.h !== (hadAuto ? original.sh : original.h);
    },
    commit(_affected, ok) {
      node._rsz = 0;
      snap?.end();
      if (!ok || !moved) {
        if (hadAuto && !(node.view && node.view.autoHeight)) {
          node.view = Object.assign({}, node.view, { autoHeight: true });
        }
        node.size.w = original.w;
        node.size.h = original.h;
        if (fontChanged && node.font_scale !== original.font) setNodeFontScale(node, original.font, false);
        layoutNode(node);
        scheduleNodeEdges(node);
        if (hadAuto) settleAutoHeightRoot(node);
        return;
      }
      if (hadAuto) persistSizeThenClearAuto(node);
      else r.lifecycle.hooks.persistNode(node);
    },
  });
}

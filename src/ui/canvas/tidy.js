import { isDockedNote } from "../../core/hole/ask.js";
import {
  canvasBuilt,
  canvasFramed,
  currentNodeId,
  isVisible,
  mode,
  nodes,
  playLandingCue,
  rootId,
  setCanvasBuilt,
  setCanvasFramed,
  setModeValue,
} from "../core.js";
import { flyReaderToRect } from "../mode-transition.js";
import { openNode, readerScroller, readerViewState } from "../reader.js";
import { putPlaces, readPlaces } from "../scroll-position.js";
import { restoreCardScrolls } from "../view-state.js";
import { animateView, applyTransform, diveTargetView } from "./camera.js";
import { createNodeEl } from "./card.js";
import { cardScreenRect, rectMostlyVisible } from "./card-composer.js";
import { rebuildEdges } from "./edges.js";
import { renderVisibility } from "./fold.js";
import { settleAutoHeightRoot } from "./gestures.js";
import { r } from "./runtime.js";
import { frameAll } from "./viewport.js";

export { tidy } from "./arrange.js";

// Canvas cards (DOM + rendered markdown for every node) are built on first
// canvas entry — with canvas as the landing surface that is effectively at
// hydrate, but the guard keeps re-entry and programmatic callers cheap.
export function ensureCanvasBuilt() {
  if (canvasBuilt) return;
  setCanvasBuilt(true);
  // Docked notes get no card: they are drawn onto their parent's, which
  // fillBody does as each card is built.
  Object.keys(nodes).forEach(function (id) {
    if (!nodes[id].el && !isDockedNote(nodes[id])) createNodeEl(nodes[id]);
  });
  renderVisibility();
  applyTransform();
}

/**
 * Build the canvas a card at a time while the browser is idle — behind a
 * reader that came up first. Entering the canvas sooner builds whatever is
 * left at once (ensureCanvasBuilt).
 */
export function prebuildCanvas() {
  const idle = window.requestIdleCallback
    ? window.requestIdleCallback.bind(window)
    : function (fn) {
        return setTimeout(function () {
          fn({ timeRemaining: () => 8 });
        }, 50);
      };
  const ids = Object.keys(nodes);
  const hole = rootId;
  function slice(deadline) {
    if (canvasBuilt || rootId !== hole) return;
    while (ids.length && deadline.timeRemaining() > 2) {
      const node = nodes[ids.shift()];
      if (node && !node.el && !isDockedNote(node)) createNodeEl(node);
    }
    if (ids.length) idle(slice);
    else ensureCanvasBuilt();
  }
  idle(slice);
}

export function setMode(m) {
  const fromReader = m === "canvas" && mode === "reader";
  // Every document the reader shows hands its place to its card, read while
  // the reader still shows it.
  const places = fromReader ? readPlaces((readerViewState()?.trail || []).map((id) => [id, readerScroller(id)])) : null;
  setModeValue(m);
  if (m === "canvas") {
    ensureCanvasBuilt();
    document.body.classList.add("mode-canvas");
    settleAutoHeightRoot(nodes[rootId]);
    if (places) {
      putPlaces(places, (id) => nodes[id]?.bodyEl);
      // Every other card goes back to where it was read to on the canvas.
      restoreCardScrolls({ except: places });
    }
    // Settle the reader back toward the card it is. If the card still sits
    // in view, the camera stays put (macOS restore: the window returns to
    // its spot). If the human panned away — or dove into a different branch
    // while reading — the camera jumps home NOW, while the opaque reader
    // still covers the canvas: the jump is invisible, the card is already
    // seated when the fade reveals it, and there is nothing to keep in sync.
    if (fromReader) {
      const target = nodes[currentNodeId];
      let rect = null;
      if (target && isVisible(target)) {
        rect = cardScreenRect(target);
        if (!rectMostlyVisible(rect)) {
          const pose = diveTargetView(target);
          animateView(pose.x, pose.y, pose.scale, { source: "flight" });
          rect = cardScreenRect(target);
        }
      }
      const flew = flyReaderToRect(rect);
      if (target && target.el) {
        // The flash confirms the landing, so it waits for the fade to
        // finish; under the fading sheet it reads as a glitch.
        const cueEl = target.el;
        if (flew)
          document.addEventListener(
            "rh-reader-flight-end",
            function () {
              playLandingCue(cueEl, "flash");
            },
            { once: true },
          );
        else playLandingCue(cueEl, "flash");
      }
    }
    // A history jump can dispose this canvas before its first frame.
    r.lifecycle.scope.raf(function () {
      rebuildEdges();
      // Frame everything only the first time; afterwards the canvas keeps the
      // pan/zoom you left it at.
      if (!canvasFramed) {
        setCanvasFramed(true);
        frameAll();
      }
    });
    r.lifecycle.hooks.scheduleViewSave();
  } else {
    openNode(currentNodeId);
  }
}

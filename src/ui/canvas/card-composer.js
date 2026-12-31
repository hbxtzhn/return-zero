import { composerActionsMarkup } from "../../core/html/markup.js";
import { presetFor, renderAskPresetActions } from "../ask-presets.js";
import { applyComposerState, wireComposerActions } from "../composer-state.js";
import {
  closed,
  flashHint,
  motionSourceFromEvent,
  sessionPhase,
  setViewAdjusted,
  view,
  viewOnly,
  viewport,
} from "../core.js";
import { applyTransform, visibleCanvasRect } from "./camera.js";
import { updateStandaloneNoteComposer } from "./document.js";
import { effH } from "./edges.js";
import { canConvertNote } from "./menu.js";
import { r } from "./runtime.js";

// A card's on-screen rect under a given camera pose (defaults to the live one).
export function cardScreenRect(node, v) {
  v = v || view;
  return {
    left: node.position.x * v.scale + v.x,
    top: node.position.y * v.scale + v.y,
    width: node.size.w * v.scale,
    height: effH(node) * v.scale,
  };
}

export function rectMostlyVisible(rect) {
  const vw = viewport.clientWidth,
    vh = viewport.clientHeight;
  const w = Math.min(rect.left + rect.width, vw) - Math.max(rect.left, 0);
  const h = Math.min(rect.top + rect.height, vh) - Math.max(rect.top, 0);
  if (w <= 0 || h <= 0) return false;
  return (w * h) / (rect.width * rect.height) >= 0.3;
}

export function cardButton(markup) {
  const template = document.createElement("template");
  template.innerHTML = markup;
  return template.content.firstElementChild;
}

// ---------- per-card follow-up composer ----------
// The scrollbar only appears once the textarea is actually at its cap —
// otherwise sub-pixel rounding paints a stray thumb next to the commit row.
export function autoGrowEl(ta, max) {
  ta.style.height = "auto";
  ta.style.height = Math.min(max, ta.scrollHeight) + "px";
  ta.style.overflowY = ta.scrollHeight > max ? "auto" : "hidden";
}

const COMPOSER_REVEAL_GAP = 16;
const composerReveal = new WeakMap();
const composerNodes = new WeakMap();
let bound = 0;
export function stopComposerReveal(node, keep) {
  const s = composerReveal.get(node);
  if (s) cancelAnimationFrame(s.raf);
  if (!keep) composerReveal.delete(node);
}
export function revealCardComposer(node) {
  const s = composerReveal.get(node);
  if (!s) return;
  cancelAnimationFrame(s.raf);
  s.raf = requestAnimationFrame(function () {
    s.raf = 0;
    if (composerReveal.get(node) !== s) return;
    const nc = node._noteComposer,
      el = nc ? node.el : node.ncComp;
    if (!el?.isConnected || s.cam.x !== view.x || s.cam.y !== view.y || s.cam.s !== view.scale) {
      stopComposerReveal(node);
      return;
    }
    const vv = window.visualViewport,
      vis = visibleCanvasRect(),
      mobile =
        window.matchMedia?.("(pointer: coarse),(max-width: 760px)").matches ||
        !!(vv && (vv.height < vis.bottom - 1 || vv.width < vis.right - 1 || vv.offsetTop > 0 || vv.offsetLeft > 0));
    if (nc && !mobile) return;
    const rect = el.getBoundingClientRect(),
      G = COMPOSER_REVEAL_GAP,
      minL = vv ? Math.max(vis.left, vv.offsetLeft) : vis.left,
      maxR = vv ? Math.min(vis.right, vv.offsetLeft + vv.width) : vis.right,
      maxB = vv ? Math.min(vis.bottom, vv.offsetTop + vv.height) : vis.bottom,
      bottom = nc ? rect.bottom : rect.top + (node.ncInner.offsetTop + node.ncInner.offsetHeight) * view.scale,
      dy = bottom - maxB + G,
      availW = maxR - minL;
    let dx = 0;
    if (mobile && rect.width <= availW) {
      const gx = Math.min(G, (availW - rect.width) / 2);
      if (rect.right + gx > maxR) dx = rect.right + gx - maxR;
      else if (rect.left - gx < minL) dx = rect.left - gx - minL;
    }
    if (dy > 0 || dx) {
      setViewAdjusted(true);
      if (dy > 0) view.y -= dy;
      view.x -= dx;
      applyTransform();
    }
    s.cam = { x: view.x, y: view.y, s: view.scale };
  });
}
export function startComposerReveal(node, ta) {
  if (ta) composerNodes.set(ta, node);
  stopComposerReveal(node);
  const sc = r.lifecycle.scope;
  if (sc && !bound) {
    bound = 1;
    const vv = window.visualViewport,
      o = { passive: true },
      fn = () => revealCardComposer(composerNodes.get(document.activeElement));
    sc.listen(window, "resize", fn, o);
    if (vv) for (const ev of ["resize", "scroll"]) sc.listen(vv, ev, fn, o);
    sc.addCleanup(() => (bound = 0));
  }
  composerReveal.set(node, { raf: 0, cam: { x: view.x, y: view.y, s: view.scale } });
  revealCardComposer(node);
}

export function buildCardComposer(node) {
  const comp = document.createElement("div");
  comp.className = "card-composer";
  const clip = document.createElement("div");
  clip.className = "nc-clip";
  clip.id = cardDrawerId(node);
  const inner = document.createElement("div");
  inner.className = "nc-inner followup-composer";
  const input = document.createElement("div");
  input.className = "ask-input";
  const ta = document.createElement("textarea");
  ta.rows = 1;
  const actions = cardButton(composerActionsMarkup());
  renderAskPresetActions(actions, "followup");
  const handle = document.createElement("button");
  handle.type = "button";
  handle.className = "nc-handle";
  handle.title = "Ask a follow-up";
  handle.setAttribute("aria-expanded", "false");
  handle.setAttribute("aria-controls", clip.id);
  const plus = document.createElement("span");
  plus.className = "nc-plus";
  plus.textContent = "+";
  handle.appendChild(plus);
  handle.appendChild(document.createTextNode(" Follow-up"));
  input.appendChild(ta);
  inner.appendChild(input);
  inner.appendChild(actions);
  clip.appendChild(inner);
  comp.appendChild(clip);
  comp.appendChild(handle);
  node.ncComp = comp;
  node.ncInner = inner;
  node.ncText = ta;
  node.ncActions = actions;
  node.ncHandle = handle;
  handle.addEventListener("click", function (e) {
    e.stopPropagation();
    openCardDrawer(node);
  });
  ta.addEventListener("input", function () {
    const prevH = ta.style.height;
    autoGrowEl(ta, 90);
    updateCardComposer(node);
    if (ta.style.height !== prevH) revealCardComposer(node);
  });
  ta.addEventListener("keydown", function (e) {
    if (e.key === "Escape") {
      e.stopPropagation();
      closeCardDrawer(node);
      handle.focus({ preventScroll: true });
    }
  });
  wireComposerActions({
    text: ta,
    actions: actions,
    onCommit: function (kind, e) {
      e.stopPropagation();
      submitCardFollowup(node, kind, cardComposerSource(e));
    },
    onLens: function (lens, e) {
      e.stopPropagation();
      submitCardLens(node, lens, cardComposerSource(e));
    },
  });
  // Click-away with an empty drawer tucks it back in (a draft keeps it out).
  ta.addEventListener("blur", function () {
    stopComposerReveal(node, 1);
    if (!ta.value.trim() && !(node.el && node.el.matches(":hover"))) closeCardDrawer(node);
  });
  return comp;
}

export function cardComposerSource(e) {
  return e && e.type === "keydown" ? "keyboard" : motionSourceFromEvent(e);
}

export function cardDrawerId(node) {
  return (
    "card-followup-" +
    String(node.id).replace(/[^A-Za-z0-9_-]/g, function (ch) {
      return "-" + ch.charCodeAt(0).toString(16) + "-";
    })
  );
}

// preventScroll matters: a plain focus() would yank the overflow-hidden
// viewport around to reveal the textarea, fighting the canvas transform.
export function openCardDrawer(node) {
  // This is a card-embedded disclosure, not a floating surface: its
  // hover/draft lifecycle owns dismissal, so it does not join the layer stack.
  node.ncComp.classList.add("open");
  node.ncHandle.setAttribute("aria-expanded", "true");
  node.ncText.focus({ preventScroll: true });
  startComposerReveal(node, node.ncText);
}

export function closeCardDrawer(node) {
  if (!node._noteComposer) stopComposerReveal(node);
  node.ncComp.classList.remove("open");
  node.ncHandle.setAttribute("aria-expanded", "false");
}

// Same intent split as every other composer: a pending doc can take notes,
// while asks wait for the answer to settle.
export function updateCardComposer(node) {
  if (node._noteComposer) {
    updateStandaloneNoteComposer(node);
    return;
  }
  if (node._noteEditor && !canConvertNote(node)) {
    const convert = node._noteEditSurface && node._noteEditSurface.querySelector('[data-commit="ask"]');
    if (convert) {
      convert.remove();
      node._noteEditSurface.querySelector(".ask-actions")?.classList.add("note-only");
    }
  }
  if (!node.ncText) return;
  // A draft in progress keeps the drawer out even when the pointer wanders off.
  const hasDraft = !!node.ncText.value.trim();
  node.ncComp.classList.toggle("nc-draft", hasDraft);
  node.ncComp.classList.toggle("composer-waiting", node.status === "pending");
  node.ncInner.classList.toggle("has-draft", hasDraft);
  applyComposerState(
    {
      text: node.ncText,
      commits: node.ncActions.querySelectorAll(".ask-commit"),
      lenses: node.ncActions.querySelectorAll(".lens"),
      wrap: node.ncInner,
    },
    { phase: sessionPhase(), pending: node.status === "pending", unavailable: !!node.source?.converting },
    r.CARD_COMPOSER_COPY,
  );
}

// The card composer's submit gate (a closed session says so out loud), and
// the shared landing: retract the drawer and refresh the composer.
export function cardComposerBlocked(node, needsSettled) {
  if (viewOnly) return true;
  if (closed) {
    flashHint("Reopen this document to continue.");
    return true;
  }
  return !node || !!node.source?.converting || (needsSettled && node.status === "pending");
}

export function settleCardSubmit(node) {
  closeCardDrawer(node);
  updateCardComposer(node);
}

export function submitCardLens(node, lens, source) {
  if (cardComposerBlocked(node, true)) return;
  const preset = presetFor("followup", lens);
  if (!preset) return;
  const kid = r.lifecycle.hooks.sendFollowup(node, node.ncText.value.trim(), lens, preset.instruction);
  if (!kid) return;
  node.ncText.value = "";
  autoGrowEl(node.ncText, 90);
  settleCardSubmit(node);
}

export function submitCardFollowup(node, commit, source) {
  if (cardComposerBlocked(node, commit === "ask")) return;
  const question = node.ncText.value.trim();
  if (!question) return;
  const kid =
    commit === "ask"
      ? r.lifecycle.hooks.sendFollowup(node, question, null)
      : r.lifecycle.hooks.sendPlacedNote(node, question);
  if (!kid) return;
  node.ncText.value = "";
  autoGrowEl(node.ncText, 90);
  settleCardSubmit(node);
}

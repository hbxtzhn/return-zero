import { systemClock } from "../core/clock.js";
import { BRANCH_FOLLOWUP, BRANCH_SELECTION } from "../core/hole/ask.js";
import { truncate } from "../core/hole/lens.js";
import { makeNode } from "../core/hole/node.js";
import { DEFAULT_CHILD } from "../core/layout.js";
import { presetFor, refreshAskPresetActions, renderAskPresetActions } from "./ask-presets.js";
import {
  answerPosition,
  autoGrowEl,
  createNodeEl,
  drawEdges,
  renderVisibility,
  revealAnswer,
  scheduleEdges,
} from "./canvas/index.js";
import { applyComposerState, wireComposerActions } from "./composer-state.js";
import {
  ask,
  askText,
  canvasBuilt,
  closed,
  composerActions,
  composerInner,
  composerText,
  currentNodeId,
  flashHint,
  frozen,
  mode,
  motionSourceFromEvent,
  nextOrder,
  nodes,
  postBrowserEvent,
  readerMain,
  registerNode,
  sessionPhase,
  shouldReduceMotion,
  uuid,
  viewOnly,
} from "./core.js";
import { createDockedNote, createPlacedNote } from "./docked-notes.js";
import { closestEl } from "./dom.js";
import { easeOutMotion } from "./easing.js";
import { cancelFrame, createModuleLifecycle, nextFrame } from "./kit/scope.js";
import { closeLightbox } from "./lightbox.js";
import { teardownNode } from "./node-teardown.js";
import { openAnchoredSurface } from "./overlay/anchor.js";
import { onPreferenceChange, reactionPrompt } from "./preferences.js";
import { openBranchBeside, syncReaderPanes } from "./reader.js";
import { charOffset, mountPdfRectMark, wrapInContainer } from "./text-marks.js";
import { refreshVisualMarks } from "./visuals.js";

const askLifecycle = createModuleLifecycle({
  defaults: function () {
    return {};
  },
});

// ===========================================================================
// ASK (shared by both views)
// ===========================================================================
export function initAskFollowups(related = null) {
  disposeAskFollowupResources(false);
  askLifecycle.register({ related });
  const askScope = askLifecycle.beginInit();
  // wireComposerActions takes a bare function — keep scope ownership explicit.
  function scopeListen(target, type, handler) {
    askScope.listen(target, type, handler);
  }
  function composerSource(e) {
    return e && e.type === "keydown" ? "keyboard" : motionSourceFromEvent(e);
  }
  renderAskPresetActions(document.getElementById("ask-actions"), "selection");
  renderAskPresetActions(composerActions, "followup");
  askScope.addCleanup(
    onPreferenceChange(function (kind) {
      if (kind === "ask-presets") refreshAskPresetActions();
    }),
  );
  askScope.listen(document, "mouseup", function (e) {
    if (inAsk(e)) return;
    if (usesMobileAskSurface()) queueMobileAsk(80);
    else askScope.timeout(maybeShowAsk, 0);
  });
  askScope.listen(document, "selectionchange", function () {
    if (usesMobileAskSurface()) queueMobileAsk(140);
  });
  askScope.listen(
    document,
    "touchend",
    function (e) {
      if (!inAsk(e) && usesMobileAskSurface()) queueMobileAsk(80);
    },
    { passive: true },
  );
  wireComposerActions({
    text: askText,
    actions: document.getElementById("ask-actions"),
    listen: scopeListen,
    onCommit: function (kind, e) {
      if (kind === "ask") submitAsk(null, composerSource(e));
      else submitNote(composerSource(e), kind === "note-window");
    },
    onLens: function (lens, e) {
      submitAsk(lens, composerSource(e));
    },
    onReaction: function (reaction) {
      submitReaction(reaction);
    },
  });
  askScope.listen(askText, "input", function () {
    autoGrowEl(askText, 110);
    updateSelectionDraftSurface();
  });
  askScope.listen(ask, "transitionend", function (e) {
    if (e.target === ask && askPosition) askPosition.update();
  });
  askScope.listen(composerText, "input", function () {
    autoGrowComposer();
    updateComposerState();
  });
  wireComposerActions({
    text: composerText,
    actions: composerActions,
    listen: scopeListen,
    onCommit: function (kind) {
      submitReaderFollowup(kind);
    },
    onLens: function (lens) {
      submitReaderFollowup("ask", lens);
    },
  });
  askScope.listen(readerMain, "wheel", interruptScrollAnimation, { passive: true });
  askScope.listen(readerMain, "touchstart", interruptScrollAnimation, { passive: true });
  askScope.listen(readerMain, "pointerdown", interruptScrollAnimation, { passive: true });
  // Each reader pane scrolls on its own; scroll does not bubble, so it is
  // caught on the way down.
  askScope.listen(
    readerMain,
    "scroll",
    function () {
      if (performance.now() > scrollAnimIgnoreUntil) cancelScrollAnimation();
    },
    { passive: true, capture: true },
  );
  askScope.listen(document, "keydown", interruptScrollAnimation);
  return disposeAskFollowups;
}

function inAsk(e) {
  return e.target && e.target.closest && e.target.closest("#ask");
}

let askPosition = null,
  askTabOwner = null,
  askOwnerCleanup = null;
let mobileSelectionTimer = 0,
  ignoreMobileSelectionUntil = 0;

function usesMobileAskSurface() {
  return !!(
    window.matchMedia &&
    (window.matchMedia("(pointer: coarse)").matches || window.matchMedia("(max-width: 760px)").matches)
  );
}
function queueMobileAsk(delay) {
  if (systemClock.now() < ignoreMobileSelectionUntil || !askLifecycle.scope) return;
  if (mobileSelectionTimer) clearTimeout(mobileSelectionTimer);
  mobileSelectionTimer = askLifecycle.scope.timeout(function () {
    mobileSelectionTimer = 0;
    maybeShowAsk();
  }, delay);
}

function selectionOwner(dc) {
  const card = dc && dc.closest && dc.closest(".card");
  if (card) return card;
  // A .doc-content outside a card or reader (docked-note popover, pinned-origin
  // proxy) is not an askable surface.
  return dc && readerMain && readerMain.contains(dc) ? dc.closest(".pane-scroll") : null;
}
function onAskOwnerKeydown(e) {
  if (e.key !== "Tab" || e.shiftKey || !ask.classList.contains("visible")) return;
  const active = document.activeElement;
  if (active !== document.body && active !== askTabOwner && !askTabOwner.contains(active)) return;
  e.preventDefault();
  askText.focus();
}
function focusAskOwner(owner) {
  if (!owner || !owner.isConnected) return;
  if (!owner.hasAttribute("tabindex")) owner.setAttribute("tabindex", "-1");
  owner.setAttribute("data-focus-quiet", "");
  owner.addEventListener(
    "blur",
    function () {
      owner.removeAttribute("data-focus-quiet");
    },
    { once: true },
  );
  try {
    owner.focus({ preventScroll: true });
  } catch (e) {
    owner.focus();
  }
}

function maybeShowAsk() {
  if (viewOnly) return;
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.toString().trim()) return;
  const anchor = sel.anchorNode && sel.anchorNode.nodeType === 3 ? sel.anchorNode.parentNode : sel.anchorNode;
  const dc = closestEl(anchor, ".doc-content");
  if (!dc) return;
  if (dc.classList.contains("rh-pdf")) return;
  const parentId = dc.dataset.nodeId;
  if (!parentId || !nodes[parentId]) return;
  const owner = selectionOwner(dc);
  if (!owner) return;
  // The surface stays open while the agent is merely away — only a fully
  // closed session cannot accept a durable note or queued ask.
  if (closed) {
    flashHint(frozen ? "This snapshot is read only." : "Reopen this document to continue.");
    return;
  }
  const range = rangeInsideDocument(sel.getRangeAt(0), dc, sel.toString());
  if (!range) return;
  const startOff = charOffset(dc, range.startContainer, range.startOffset);
  const endOff = charOffset(dc, range.endContainer, range.endOffset);
  if (endOff <= startOff) return;
  if (ask.classList.contains("visible")) hideAsk();
  selectionDraft = {
    parentId: parentId,
    container: dc,
    selectedText: sel.toString().trim(),
    startOff: startOff,
    endOff: endOff,
    range: range.cloneRange(),
  };
  askText.value = "";
  updateSelectionDraftSurface();
  paintSelectionHighlight(selectionDraft.range);
  ask.classList.add("visible");
  updateSelectionComposerState();
  const virtualAnchor = {
    getBoundingClientRect: function () {
      return selectionDraft.range.getBoundingClientRect();
    },
    contextElement: dc,
  };
  askTabOwner = owner;
  askOwnerCleanup = askLifecycle.scope
    ? askLifecycle.scope.listen(document, "keydown", onAskOwnerKeydown)
    : function () {
        document.removeEventListener("keydown", onAskOwnerKeydown);
      };
  // The box takes focus on open so the question can be typed immediately —
  // focusing collapses the native selection, so the cloned Range plus the
  // painted highlight carry it, and Escape puts the selection back.
  openAskSurface(virtualAnchor, owner);
}

function rangeInsideDocument(range, dc, selectedText) {
  if (dc.contains(range.startContainer) && dc.contains(range.endContainer)) return range;
  // A browser paragraph-selection gesture includes the following block
  // boundary. For a card's final paragraph that boundary is the card composer,
  // just outside .doc-content. Clip such structural promotion back to the
  // document, but still reject a real selection dragged into another surface.
  if (!range.intersectsNode(dc)) return null;
  const clipped = range.cloneRange();
  try {
    if (!dc.contains(clipped.startContainer)) clipped.setStart(dc, 0);
    if (!dc.contains(clipped.endContainer)) clipped.setEnd(dc, dc.childNodes.length);
  } catch (e) {
    return null;
  }
  return clipped.toString().trim() === selectedText.trim() ? clipped : null;
}
let selectionDraft = null;
function composedClosest(node, selector) {
  let current = node && node.nodeType === 1 ? node : node?.parentElement;
  while (current) {
    if (current.matches?.(selector)) return current;
    current = current.parentElement || current.getRootNode?.().host || null;
  }
  return null;
}
export function showAskFromSelection(options) {
  if (viewOnly) return false;
  const parentId = options && options.parentId;
  const parent = parentId && nodes[parentId];
  if (!parent || parent.source?.converting) return false;
  if (closed) {
    flashHint(frozen ? "This snapshot is read only." : "Reopen this document to continue.");
    return false;
  }
  const anchorEl = options.anchorRectEl;
  // Virtual anchors (a selection range) carry their element as contextElement.
  const anchorNode =
    anchorEl && anchorEl.closest ? anchorEl : anchorEl && anchorEl.contextElement ? anchorEl.contextElement : null;
  const overLightbox = !!composedClosest(anchorNode, ".rh-lightbox");
  selectionDraft = {
    parentId: parentId,
    container: anchorNode && anchorNode.closest ? anchorNode.closest(".doc-content") : null,
    selectedText: String(options.selectedText || "").trim(),
    startOff: options.mdStart,
    endOff: options.mdEnd,
    pdfAnchor: options.pdfAnchor || null,
    blockAnchor: options.blockAnchor || null,
    closePreview: options.closePreview,
    overLightbox,
    range: options.range || null,
  };
  ask.classList.toggle("over-lightbox", overLightbox);
  askText.value = "";
  updateSelectionDraftSurface();
  if (selectionDraft.range) paintSelectionHighlight(selectionDraft.range);
  ask.classList.add("visible");
  updateSelectionComposerState();
  const owner = selectionOwner(selectionDraft.container) || readerMain;
  askTabOwner = owner;
  askOwnerCleanup = askLifecycle.scope
    ? askLifecycle.scope.listen(document, "keydown", onAskOwnerKeydown)
    : function () {
        document.removeEventListener("keydown", onAskOwnerKeydown);
      };
  openAskSurface(anchorEl, owner);
  return true;
}
function repositoryActions() {
  return [document.getElementById("ask-implementation"), document.getElementById("ask-reuse")].filter(Boolean);
}

function openAskSurface(anchor, owner) {
  const mobile = usesMobileAskSurface();
  const related = askLifecycle.hooks.related;
  const draft = selectionDraft;
  for (const implementation of repositoryActions()) {
    implementation.hidden =
      !related || viewOnly || !draft?.selectedText || !nodes[draft.parentId]?.extensions?.github?.commit;
    implementation.onclick = function (event) {
      if (draft !== selectionDraft || implementation.hidden) return;
      const goal = implementation.id === "ask-reuse" ? askText.value.trim() : "";
      askText.value = implementation.textContent.trim() + (goal ? "\n" + goal : "");
      submitAsk(null, motionSourceFromEvent(event));
    };
  }
  const trigger = document.getElementById("ask-related");
  if (trigger) trigger.hidden = true;
  if (related && draft?.selectedText && trigger && !draft.overLightbox) {
    const start = draft.range?.startContainer;
    const paragraph = closestEl(start?.parentElement, "p, li, pre, blockquote, td, h1, h2, h3, h4");
    const query = { selection: draft.selectedText, context: paragraph?.textContent || "" };
    related.count(draft.parentId, query).then(function (count) {
      if (draft !== selectionDraft || !count) return;
      trigger.querySelector(".related-count").textContent = count + " 条关联";
      trigger.hidden = false;
      trigger.onclick = function () {
        if (draft !== selectionDraft) return;
        hideAsk();
        related.open(draft.parentId, owner, query);
      };
    });
  }
  ask.classList.toggle("mobile-sheet", mobile);
  const surfaceAnchor = mobile ? mobileViewportAnchor(owner) : anchor;
  askPosition = openAnchoredSurface({
    surface: ask,
    anchor: surfaceAnchor,
    placement: mobile ? "top-center" : "bottom-start",
    // The mobile sheet is anchored to the visual viewport, not to the selected
    // text — the viewport can't scroll away from itself.
    trackAnchorVisibility: !mobile,
    restoreFocus: false,
    preventOutsidePointerDefault: function (event) {
      const path = typeof event.composedPath === "function" ? event.composedPath() : [];
      return !!composedClosest(path[0] || event.target, ".viz-mounted, .rh-lightbox");
    },
    ignoreOutsidePointer: function (event) {
      return !!closestEl(event.target, ".rh-pdf-zoom-control");
    },
    onClose: function (reason) {
      const escapeOwner = reason === "escape" ? owner : null;
      const keepRange = reason === "escape" && selectionDraft ? selectionDraft.range : null;
      hideAsk();
      if (escapeOwner) focusAskOwner(escapeOwner);
      restoreSelectionRange(keepRange);
    },
  });
  autoGrowEl(askText, 110); // Must run after the surface leaves display:none.
  if (!mobile) askText.focus({ preventScroll: true });
}
function mobileViewportAnchor(owner) {
  return {
    contextElement: owner,
    getBoundingClientRect: function () {
      const viewport = window.visualViewport;
      const left = viewport ? viewport.offsetLeft : 0;
      const top = viewport ? viewport.offsetTop : 0;
      const width = viewport ? viewport.width : window.innerWidth;
      const height = viewport ? viewport.height : window.innerHeight;
      const bottom = top + height;
      return {
        left: left,
        right: left + width,
        top: bottom,
        bottom: bottom,
        width: width,
        height: 0,
        x: left,
        y: bottom,
      };
    },
  };
}
function restoreSelectionRange(range) {
  if (!range) return;
  ignoreMobileSelectionUntil = systemClock.now() + 300;
  try {
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  } catch (e) {}
}
export function hideAsk() {
  if (askPosition) {
    askPosition.dispose();
    askPosition = null;
  }
  if (askOwnerCleanup) {
    const cleanup = askOwnerCleanup;
    askOwnerCleanup = null;
    cleanup();
  }
  askTabOwner = null;
  for (const implementation of repositoryActions()) {
    implementation.hidden = true;
    implementation.onclick = null;
  }
  const related = document.getElementById("ask-related");
  if (related) {
    related.hidden = true;
    related.onclick = null;
  }
  ask.classList.remove("visible", "has-draft", "over-lightbox");
  selectionDraft = null;
  clearSelectionHighlight();
}

export function disposeAskFollowups() {
  disposeAskFollowupResources(true);
}

function disposeAskFollowupResources(resetHooks) {
  hideAsk();
  cancelScrollAnimation();
  askLifecycle.dispose(resetHooks);
  selectionDraft = null;
  askTabOwner = null;
  askOwnerCleanup = null;
  if (mobileSelectionTimer) clearTimeout(mobileSelectionTimer);
  mobileSelectionTimer = 0;
  ignoreMobileSelectionUntil = 0;
  scrollAnimId = 0;
  scrollAnimIgnoreUntil = 0;
  askText.value = "";
  composerText.value = "";
  draftOwner = null;
  drafts = new WeakMap();
}
// Custom Highlight API — keeps the selected text visibly marked while the popup
// has focus. One steady wash for the popup's whole lifetime: the commit
// buttons say what Enter does, so the selection never changes color under
// the typist. Best-effort: browsers without it fall back to today's look.
function paintSelectionHighlight(range) {
  try {
    if (window.Highlight && window.CSS && CSS.highlights) CSS.highlights.set("rh-ask", new Highlight(range));
  } catch (e) {}
}
function clearSelectionHighlight() {
  try {
    if (window.CSS && CSS.highlights) CSS.highlights.delete("rh-ask");
  } catch (e) {}
}
function updateSelectionDraftSurface() {
  ask.classList.toggle("has-draft", !!askText.value.trim());
  updateSelectionComposerState();
}

export function updateSelectionComposerState() {
  if (!ask || !ask.classList.contains("visible") || !selectionDraft) return;
  const parent = nodes[selectionDraft.parentId];
  const parentPending = !!parent && parent.status === "pending";
  const actions = document.getElementById("ask-actions");
  applyComposerState(
    {
      text: askText,
      commits: actions.querySelectorAll(".ask-commit"),
      lenses: actions.querySelectorAll(".lens"),
      wrap: ask,
    },
    { phase: sessionPhase(), pending: parentPending, unavailable: !parent || !!parent.source?.converting },
    {
      frozen: "Read-only snapshot",
      closed: "Session ended",
      pending: "This answer is still being written…",
      away: "Ask AI…",
      live: "Ask AI…",
    },
  );
  const noteCommit = /** @type {HTMLButtonElement | null} */ (actions.querySelector('[data-commit="note"]'));
  if (noteCommit) noteCommit.title = "Save note (Alt+Enter)";
  if (selectionDraft.blockAnchor) {
    if (noteCommit) {
      noteCommit.disabled = true;
      noteCommit.dataset.intentBlocked = "true";
      noteCommit.title = "Visual selections can be asked about";
    }
  }
  const noteBlocked = !noteCommit || noteCommit.dataset.intentBlocked === "true";
  /** @type {NodeListOf<HTMLButtonElement>} */ (actions.querySelectorAll(".thumb")).forEach(function (thumb) {
    thumb.disabled = noteBlocked;
    thumb.dataset.intentBlocked = noteBlocked ? "true" : "false";
  });
}

function retirePdfConversionAction(parent) {
  parent?.bodyEl?.querySelector(".rh-pdf-convert")?.remove();
  if (mode === "reader")
    readerMain.querySelector('.doc-content[data-node-id="' + parent.id + '"] .rh-pdf-convert')?.remove();
  // Reader stays mounted while Canvas is visible, so retire its docked action
  // too; otherwise switching modes would resurrect an invalid conversion.
  document
    .querySelector('#tb-document .rh-pdf-reader-toolbar[data-pdf-node-id="' + parent.id + '"] .rh-pdf-convert')
    ?.remove();
}

function submitAsk(lensKey, source) {
  if (!selectionDraft || closed) return;
  const parent = nodes[selectionDraft.parentId];
  if (!parent) {
    hideAsk();
    return;
  }
  if (parent.status === "pending" || parent.source?.converting) return;
  const preset = lensKey ? presetFor("selection", lensKey) : null;
  const lens = preset ? lensKey : null;
  const question = askText.value.trim();
  const instruction = preset?.instruction || null;
  const requestId = uuid(),
    childId = uuid();
  const pos = answerPosition(parent, selectionDraft.range);
  const anchor = selectionDraft.blockAnchor
    ? { block: selectionDraft.blockAnchor }
    : { offset_start: selectionDraft.startOff, offset_end: selectionDraft.endOff };
  if (selectionDraft.pdfAnchor) anchor.pdf = selectionDraft.pdfAnchor;
  const node = Object.assign(
    makeNode({
      id: childId,
      parent_id: parent.id,
      title: preset ? preset.label : question ? truncate(question, 48) : "…",
      html: "",
      markdown: "",
      base_url: parent.base_url || null,
      base_url_source: parent.base_url ? "inherited" : null,
      read: false,
      origin: {
        selected_text: selectionDraft.selectedText,
        question: question,
        lens: lens,
        ...(instruction ? { instruction: instruction } : {}),
        anchor: anchor,
        branch_type: BRANCH_SELECTION,
      },
      position: { x: pos.x, y: pos.y },
      size: { w: DEFAULT_CHILD.w, h: DEFAULT_CHILD.h },
      collapsed: false,
      status: "pending",
    }),
    { html: "", _order: nextOrder(), _startTs: systemClock.now() },
  );
  registerNode(node);
  retirePdfConversionAction(parent);
  const isPdfRegion = !!selectionDraft.pdfAnchor;
  function revealCreatedBranch(response) {
    if (response && response.crop_asset) node.origin.crop_asset = response.crop_asset;
    if (canvasBuilt && !node.el) {
      createNodeEl(node, true);
      renderVisibility();
      drawEdges();
    }

    // Mark inline in whichever views currently render the parent doc. Wrap via
    // offsets (always text-node endpoints) — a live Range can end on an element
    // boundary, which the text-walker can't terminate on.
    if (isPdfRegion) {
      if (mode === "reader")
        mountPdfRectMark(
          readerMain.querySelector('.doc-content[data-node-id="' + parent.id + '"]'),
          anchor,
          childId,
          "rh-pdf-mark mark-pending",
        );
      if (parent.bodyEl)
        mountPdfRectMark(parent.bodyEl.querySelector(".doc-content"), anchor, childId, "rh-pdf-mark mark-pending");
      scheduleEdges();
    } else if (mode === "reader") {
      const rdc = readerMain.querySelector('.doc-content[data-node-id="' + parent.id + '"]');
      wrapInContainer(rdc, anchor, childId, "hl mark-pending");
    }
    if (parent.bodyEl && !isPdfRegion) {
      wrapInContainer(parent.bodyEl.querySelector(".doc-content"), anchor, childId, "hl mark-pending");
      scheduleEdges();
    }
    if (anchor.block) refreshVisualMarks(parent.id, anchor.block.block_id);
    // The answer opens beside the words it was asked about and streams there
    // while the reader keeps reading.
    openBranchBeside(childId);
    revealAnswer(parent, node);
  }

  const sel = window.getSelection();
  if (sel) sel.removeAllRanges();
  const closePreview = selectionDraft.closePreview || (selectionDraft.overLightbox && closeLightbox);
  hideAsk();
  if (closePreview) closePreview();
  const request = postBrowserEvent({
    type: "branch_request",
    request_id: requestId,
    node_id: childId,
    parent_id: parent.id,
    selected_text: node.origin.selected_text,
    question: question,
    lens: lens,
    ...(instruction ? { instruction: instruction } : {}),
    anchor: anchor,
    branch_type: BRANCH_SELECTION,
    position: { x: node.position.x, y: node.position.y },
    size: { w: node.size.w, h: node.size.h },
  });
  if (isPdfRegion) {
    // The host prepares and persists the crop before acknowledging this ask.
    // Keep the node registered for streamed events, but do not paint an empty
    // card: its first visible frame already contains the durable clip.
    request.then(function (res) {
      if (!res || !res.ok) rollbackBranch(node);
      else revealCreatedBranch(res);
    });
  } else {
    revealCreatedBranch(null);
    request.then(function (res) {
      if (!res || !res.ok) rollbackBranch(node);
    });
  }
}

// An ordinary Note commit docks on the words it marks. The hidden place
// chord takes the same note path but asks the shared placement primitive to
// give it geometry immediately.
function submitNote(source, placed) {
  if (!selectionDraft || closed) return;
  if (selectionDraft.blockAnchor) return;
  const markdown = askText.value.trim();
  if (!markdown) return;
  const draft = selectionDraft,
    parent = nodes[draft.parentId];
  if (!parent) {
    hideAsk();
    return;
  }
  const anchor = { offset_start: draft.startOff, offset_end: draft.endOff };
  if (draft.pdfAnchor) anchor.pdf = draft.pdfAnchor;
  const create = placed ? createPlacedNote : createDockedNote;
  const node = create(parent, markdown, {
    anchor: anchor,
    selectedText: draft.selectedText,
    sourceRect: placed ? ask.getBoundingClientRect() : null,
  });
  if (!node) return;
  const sel = window.getSelection();
  if (sel) sel.removeAllRanges();
  hideAsk();
}

function submitReaction(reaction) {
  if (!selectionDraft || closed || selectionDraft.blockAnchor || askText.value !== "") return;
  const draft = selectionDraft,
    parent = nodes[draft.parentId];
  if (!parent) {
    hideAsk();
    return;
  }
  const glyph = reaction === "up" ? "👍" : reaction === "down" ? "👎" : null;
  if (!glyph) return;
  const anchor = { offset_start: draft.startOff, offset_end: draft.endOff };
  if (draft.pdfAnchor) anchor.pdf = draft.pdfAnchor;
  const node = createDockedNote(parent, glyph, {
    anchor: anchor,
    selectedText: draft.selectedText,
    reaction: true,
    instruction: reactionPrompt(reaction)?.instruction,
  });
  if (!node) return;
  const sel = window.getSelection();
  if (sel) sel.removeAllRanges();
  hideAsk();
}

// ---------- follow-up composer ----------
// One textarea moves between panes. Keep drafts on the node identity, never
// on a persisted field, so reopening the same document cannot leak a draft.
const pendingDrafts = new WeakMap();
export function settleDraft(node, failed = false) {
  if (failed) pendingDrafts.get(node)?.();
  pendingDrafts.delete(node);
}
let draftOwner = null;
let drafts = new WeakMap();
function rememberDraft() {
  return [composerText.value, composerText.selectionStart, composerText.selectionEnd, composerText.selectionDirection];
}
function loadDraft(draft) {
  const [text, start, end, direction] = draft || ["", 0, 0];
  composerText.value = text;
  composerText.setSelectionRange(start, end, direction);
  autoGrowComposer();
}
export function updateComposerState() {
  const current = nodes[currentNodeId];
  if (mode === "reader" && current && draftOwner !== current) {
    if (draftOwner) drafts.set(draftOwner, rememberDraft());
    draftOwner = current;
    loadDraft(drafts.get(current));
  }
  const pending = !!current && current.status === "pending";
  composerInner.classList.toggle("has-draft", !!composerText.value.trim());
  // Nothing to follow up on until the answer is whole: the bar waits unseen,
  // its room kept, and fades in once the last word lands.
  composerInner.parentElement?.classList.toggle("composer-waiting", pending);
  // A missing agent doesn't disable asking — questions queue server-side and
  // are answered when it returns. Only a closed session (server gone) does.
  applyComposerState(
    {
      text: composerText,
      commits: composerActions.querySelectorAll(".ask-commit"),
      lenses: composerActions.querySelectorAll(".lens"),
      wrap: composerInner,
    },
    {
      phase: sessionPhase(),
      pending: pending,
      unavailable: !current || !!current.source?.converting,
    },
    {
      frozen: "This snapshot is read only.",
      closed: "Reopen this document to continue.",
      pending: "This answer is still being written…",
      away: "Waiting for a response…",
      live: "Ask AI…",
    },
  );
}
function autoGrowComposer() {
  autoGrowEl(composerText, 140);
}

// Shared follow-up submission: from the reader composer or a card's docked
// one. Every direct child uses the same Reader branch rail.
export function sendFollowup(parent, question, lens, instruction = null, rejected = null) {
  if (viewOnly || parent?.source?.converting) return null;
  const requestId = uuid(),
    childId = uuid();
  const pos = answerPosition(parent);
  const node = Object.assign(
    makeNode({
      id: childId,
      parent_id: parent.id,
      title: lens ? presetFor("followup", lens)?.label || String(lens) : truncate(question, 48),
      html: "",
      markdown: "",
      base_url: parent.base_url || null,
      base_url_source: parent.base_url ? "inherited" : null,
      read: false,
      origin: {
        selected_text: "",
        question: question,
        lens: lens,
        ...(instruction ? { instruction: instruction } : {}),
        anchor: null,
        branch_type: BRANCH_FOLLOWUP,
      },
      position: { x: pos.x, y: pos.y },
      size: { w: DEFAULT_CHILD.w, h: DEFAULT_CHILD.h },
      collapsed: false,
      status: "pending",
    }),
    { html: "", _order: nextOrder(), _startTs: systemClock.now() },
  );
  registerNode(node);
  retirePdfConversionAction(parent);
  if (canvasBuilt) {
    createNodeEl(node, true);
    renderVisibility();
    drawEdges();
  }
  openBranchBeside(childId);
  revealAnswer(parent, node);
  const payload = {
    type: "branch_request",
    request_id: requestId,
    node_id: childId,
    parent_id: parent.id,
    selected_text: "",
    question: question,
    lens: lens,
    ...(instruction ? { instruction: instruction } : {}),
    anchor: null,
    branch_type: BRANCH_FOLLOWUP,
    position: { x: node.position.x, y: node.position.y },
    size: { w: node.size.w, h: node.size.h },
  };
  if (rejected) pendingDrafts.set(node, rejected);
  postBrowserEvent(payload).then(function (res) {
    if ((!res || !res.ok) && nodes[node.id] === node && node.status !== "answered") {
      rollbackBranch(node);
      settleDraft(node, true);
    }
  });
  return node;
}

// scrollTo({behavior:"smooth"}) proved unreliable here, so the one deliberate
// scroll in the app (submit → your new question) is driven by hand. rAF never
// fires in a hidden window — jump instantly there instead of never arriving.
let scrollAnimId = 0,
  scrollAnimIgnoreUntil = 0,
  scrollFrameCleanup = null;
function cancelScrollAnimation() {
  scrollAnimId++;
  clearScrollFrame();
}
function clearScrollFrame() {
  if (!scrollFrameCleanup) return;
  const cleanup = scrollFrameCleanup;
  scrollFrameCleanup = null;
  cleanup();
}
function scheduleScrollFrame(callback) {
  clearScrollFrame();
  const id = nextFrame(run);
  const cancel = function () {
    cancelFrame(id);
  };
  scrollFrameCleanup = askLifecycle.scope ? askLifecycle.scope.addCleanup(cancel) : cancel;
  function run(timestamp) {
    const cleanup = scrollFrameCleanup;
    scrollFrameCleanup = null;
    if (cleanup) cleanup();
    callback(timestamp);
  }
}
function setAnimatedScrollTop(el, value) {
  scrollAnimIgnoreUntil = performance.now() + 80;
  el.scrollTop = value;
}
export function animateScroll(el, target, source) {
  const myId = ++scrollAnimId;
  if (document.hidden || shouldReduceMotion() || source !== "pointer") {
    el.scrollTop = target;
    return;
  }
  const s = el.scrollTop,
    t0 = performance.now(),
    D = 240;
  function step(t) {
    if (myId !== scrollAnimId) return;
    const p = Math.min(1, (t - t0) / D),
      k = easeOutMotion(p);
    setAnimatedScrollTop(el, s + (target - s) * k);
    if (p < 1) scheduleScrollFrame(step);
  }
  scheduleScrollFrame(step);
}
function interruptScrollAnimation() {
  cancelScrollAnimation();
}
// The reader composer's submit gate: null when the session or the current
// document can't take a new branch (a closed session says so out loud).
function readerComposerParent(needsSettled) {
  if (closed) {
    flashHint(frozen ? "This is a read-only snapshot." : "Reopen this document to continue.");
    return null;
  }
  const parent = nodes[currentNodeId];
  if (
    !parent ||
    viewOnly ||
    mode !== "reader" ||
    parent !== draftOwner ||
    parent.source?.converting ||
    (needsSettled && parent.status === "pending")
  )
    return null;
  return parent;
}
function submitReaderFollowup(commit, lens = null) {
  const parent = readerComposerParent(commit === "ask");
  const question = composerText.value.trim();
  const preset = lens && presetFor("followup", lens);
  if (!parent || (!question && !preset)) return;
  const draft = rememberDraft();
  const session = drafts;
  // Opening the answer may synchronously move the composer to the child.
  // Clear the sender first, and never overwrite a newer draft on rejection.
  loadDraft(null);
  updateComposerState();
  function restore() {
    if (session !== drafts || !draft[0]) return;
    if (draftOwner !== parent) {
      if (!drafts.get(parent)?.[0]) drafts.set(parent, draft);
    } else if (!composerText.value) {
      loadDraft(draft);
      updateComposerState();
    }
  }
  const node =
    commit === "ask"
      ? sendFollowup(parent, question, lens, preset?.instruction, restore)
      : createPlacedNote(parent, question, { rejected: restore });
  if (!node) restore();
}

// Undo an optimistic branch whose request the server rejected/never received.
// No-op if the node is already gone, or if an answer raced in ahead of the
// failed-POST callback (don't delete a node the agent actually answered).
export function rollbackBranch(node, restore) {
  const live = nodes[node.id];
  if (!live || live.status === "answered") return;
  const blockId = live.origin?.anchor?.block?.block_id || "";
  const parentId = live.parent_id;
  if (restore) restore(live);
  else teardownNode(node.id);
  if (blockId && parentId) refreshVisualMarks(parentId, blockId);
  if (canvasBuilt) drawEdges();
  if (mode === "reader") syncReaderPanes();
  flashHint("Could not send the question. Try again.");
}

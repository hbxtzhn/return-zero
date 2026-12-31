import {
  animateScroll,
  disposeAskFollowups,
  hideAsk,
  initAskFollowups,
  rollbackBranch,
  sendFollowup,
  showAskFromSelection,
  updateComposerState,
} from "./ask-followups.js";
import {
  closeShare,
  commitPendingBranchRemoval,
  copyNodeLink,
  copyNodeMarkdown,
  disposeBranchSurfaces,
  initBranchSurfaces,
  offerLayoutUndo,
  removeBranch,
} from "./branch-surfaces.js";
import {
  closeCardMenu,
  disposeCanvasView,
  diveToNode,
  ensureCanvasBuilt,
  initCanvasView,
  raiseCard,
  scheduleEdges,
  setMode,
  toggleCollapse,
} from "./canvas/index.js";
import { disposeChrome, initChrome } from "./chrome-init.js";
import { closed, disposeCore, frozen, goToNode, initCore, mode, nodes, setCurrentNodeId, viewOnly } from "./core.js";
import {
  closeDockedNotePopover,
  createPlacedNote,
  disposeDockedNotes,
  initDockedNotes,
  paintDockedNote,
  positionDockedNotes,
  renderDockedNotes,
  revealDockedNote,
  watchDocumentLayout,
} from "./docked-notes.js";
import { disposeImageUx, mountDocImages } from "./image-ux.js";
import { createCleanupScope } from "./kit/scope.js";
import { disposePalette, initPalette } from "./palette.js";
import { disposeReader, initReader, openNode } from "./reader.js";
import { ensureNodeHtml, setRendererAssetData } from "./renderer.js";
import { closeSettingsSheet, initSettingsSheet, registerSettingsSection } from "./settings-sheet.js";
import { disposeVisuals, initVisuals } from "./visuals.js";

let activeRuntime = null;

function noop() {}
function resolved() {
  return Promise.resolve({ ok: true });
}

/** @param {{hydration?: any, host?: any, capabilities?: any}} [options] */
export function createRabbitholeUi({ hydration, host, capabilities } = {}) {
  if (activeRuntime && !activeRuntime.disposed) {
    throw new Error("Dispose the active Rabbithole UI before starting another one");
  }

  host = host || {};
  capabilities = capabilities || {};
  const post = typeof host.post === "function" ? host.post : resolved;
  const putAsset = typeof host.putAsset === "function" ? host.putAsset : resolved;
  const deleteAsset = typeof host.deleteAsset === "function" ? host.deleteAsset : resolved;
  const scope = createCleanupScope();
  let disposed = false;
  let runtime;

  function own(cleanup) {
    scope.addCleanup(cleanup);
  }

  try {
    const visualRuntimeHooks = {
      post: post,
      getNode: function (id) {
        return nodes[id] || null;
      },
      getBlockBranches: function (nodeId, blockId) {
        return Object.values(nodes).filter(function (node) {
          return node.parent_id === nodeId && node.origin?.anchor?.block?.block_id === blockId;
        });
      },
      openBranch: function (id) {
        openNode(id);
      },
      askSelection: showAskFromSelection,
      canAsk: function () {
        return !frozen && !closed && !viewOnly;
      },
    };
    if (typeof capabilities.loadMermaid === "function") visualRuntimeHooks.loadMermaid = capabilities.loadMermaid;
    initVisuals(visualRuntimeHooks);
    own(disposeCore);
    own(function () {
      setRendererAssetData(null);
    });
    own(disposeVisuals);
    own(disposeImageUx);
    const mountImages = function (dc, surfaceKey) {
      mountDocImages(dc, surfaceKey, {
        hideAsk: hideAsk,
        scheduleEdges: scheduleEdges,
        provenanceFor: function (nodeId, assetName) {
          const generatedImages = nodes[nodeId]?.extensions?.generated_images;
          const provenance = generatedImages && generatedImages[assetName];
          return provenance && typeof provenance === "object" ? provenance : null;
        },
      });
    };

    initCore(hydration, {
      post: post,
      putAsset: putAsset,
      deleteAsset: deleteAsset,
      openNode: openNode,
      ensureNodeHtml: ensureNodeHtml,
      persistNode: host.persistNode || noop,
      revealDockedNote: revealDockedNote,
      mountDocImages: mountImages,
      mountPdfView: capabilities.mountPdfView || null,
      ensureCanvasBuilt: ensureCanvasBuilt,
      diveToNode: diveToNode,
      scheduleEdges: scheduleEdges,
      modeChanged: capabilities.modeChanged || noop,
    });
    const readerHooks = {
      learning: capabilities.learning || null,
      hideAsk: hideAsk,
      updateComposerState: updateComposerState,
      scheduleViewSave: host.scheduleViewSave || noop,
      setMode: setMode,
      raiseCard: raiseCard,
      mountDocImages: mountImages,
      animateScroll: animateScroll,
      renderDockedNotes: renderDockedNotes,
      watchDocumentLayout: watchDocumentLayout,
    };
    const canvasHooks = {
      learning: capabilities.learning || null,
      hideAsk: hideAsk,
      sendFollowup: sendFollowup,
      sendPlacedNote: createPlacedNote,
      renderDockedNotes: renderDockedNotes,
      positionDockedNotes: positionDockedNotes,
      watchDocumentLayout: watchDocumentLayout,
      closeDockedNotePopover: closeDockedNotePopover,
      rollbackBranch: rollbackBranch,
      copyNodeMarkdown: copyNodeMarkdown,
      zoomOutAtLimit: capabilities.zoomOutAtLimit || null,
      deleteDocument: capabilities.deleteDocument || null,
      extractBranch: capabilities.extractBranch || null,
      related: capabilities.related || null,
      copyNodeLink: copyNodeLink,
      canLinkCards: function () {
        return !frozen && typeof capabilities.cardLink === "function";
      },
      offerLayoutUndo,
      removeBranch: removeBranch,
      persistNode: host.persistNode || noop,
      persistNodesBulk: host.persistNodesBulk || noop,
      scheduleViewSave: host.scheduleViewSave || noop,
      createCanvasMaintenance: capabilities.canvasMaintenanceFactory || null,
      knownTags:
        capabilities.knownTags ||
        function () {
          return [];
        },
    };
    const paletteHooks = {
      hideAsk: hideAsk,
      closeShare: closeShare,
      closeCardMenu: closeCardMenu,
      crossSearch: capabilities.crossSearch || null,
    };
    const branchHooks = {
      exportSnapshot: capabilities.exportSnapshot || null,
      exportPortable: capabilities.exportPortable || null,
      cardLink: capabilities.cardLink || null,
      renderDockedNotes: renderDockedNotes,
      paintDockedNote: paintDockedNote,
    };

    /* The gear lives in the shared taskbar, which outlives any one hole: the
       sheet binds once per host and every hole simply re-confirms it. Sections
       are data — a host that registers none still gets Appearance. */
    (capabilities.settingsSections || []).forEach(function (section) {
      registerSettingsSection(section);
    });
    initSettingsSheet({ hostLabel: capabilities.settingsHostLabel });
    own(function () {
      if (!runtime?.keepSettings) closeSettingsSheet({ restoreFocus: false });
    });

    initReader(readerHooks);
    own(disposeReader);
    initCanvasView(canvasHooks);
    own(disposeCanvasView);
    // After the reader and the canvas, so a docked note's own click handling
    // sees the event once its surfaces have declined it.
    initDockedNotes();
    own(disposeDockedNotes);
    if (capabilities.learning?.dispose) own(capabilities.learning.dispose);
    if (capabilities.related) own(capabilities.related.dispose);
    initAskFollowups(capabilities.related);
    own(disposeAskFollowups);
    initPalette(paletteHooks);
    own(disposePalette);
    initBranchSurfaces(branchHooks);
    own(disposeBranchSurfaces);
    if (typeof host.start === "function") host.start();
    initChrome({
      connectSse: host.connect || null,
      post: post,
      refreshStatus: host.refreshStatus || noop,
    });
    own(disposeChrome);
  } catch (error) {
    disposeOwned();
    throw error;
  }

  runtime = {
    keepSettings: false,
    get disposed() {
      return disposed;
    },
    /* Bring one card to the human from outside the document — a card link,
       a graph click, a search hit in another document: the canvas glides to
       it, unfolds it if folded, and makes it the current card. */
    focusNode: function (id) {
      const node = nodes[id];
      if (!node || disposed) return false;
      if (mode !== "canvas") setMode("canvas");
      ensureCanvasBuilt();
      if (node.collapsed) toggleCollapse(node);
      setCurrentNodeId(node.id);
      goToNode(node, "keyboard");
      return true;
    },
    flush: function () {
      return typeof host.flush === "function" ? Promise.resolve(host.flush()) : Promise.resolve();
    },
    dispose: async function () {
      if (disposed) return;
      disposed = true;
      if (activeRuntime === runtime) activeRuntime = null;
      const errors = [];
      try {
        await commitPendingBranchRemoval();
      } catch (error) {
        errors.push(error);
      }
      if (typeof host.dispose === "function") {
        try {
          await host.dispose();
        } catch (error) {
          errors.push(error);
        }
      }
      try {
        disposeOwned();
      } catch (error) {
        errors.push(error);
      }
      if (errors.length === 1) throw errors[0];
      if (errors.length) throw new AggregateError(errors, "Rabbithole UI disposal failed");
    },
  };
  activeRuntime = runtime;
  return runtime;

  function disposeOwned() {
    scope.dispose();
  }
}

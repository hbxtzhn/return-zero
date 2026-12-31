import { providerFor } from "./provider/provider-registry.js";
import { SETTINGS_KEY, loadSettings, saveSettings } from "./settings/settings.js";
import { getApiKey } from "./settings/credential-store.js";
import { mountLanguageSettings } from "./settings/language-settings.js";
import { initReading, mountReadingSettings } from "./settings/reading.js";
import { mountFooterSettings } from "./settings/footer.js";
import { getGenerationSetupStatus, invalidateGenerationSetup } from "./settings/setup-readiness.js";
import { installTestSeam } from "./test-seam.js";
import { IdbStore } from "./store/idb-store.js";
import { createNavigation } from "./navigation.js";
import { openDialog } from "../ui/primitives/dialog.js";
import { isToLearnTag } from "../core/hole/tags.js";
import { escapeHtml } from "../core/utils.js";
import { buttonMarkup } from "../core/html/markup.js";
import { iconSvg } from "../core/html/icons.js";
import { closestEl } from "../ui/dom.js";
import { isComposingText, isSubmitEnter, isTypingTarget } from "../ui/input-intent.js";
import { initSettingsSheet, mountAppearance, openSettingsSheet, registerSettingsSection } from "../ui/settings-sheet.js";
import { applyTheme, toggleTheme } from "../ui/preferences.js";
import { createWhimsicalHoleId, holeIdFromPathname, pathnameForHole } from "./hole-id.js";
import { getMermaidSource, loadMermaidRuntime } from "./mermaid-runtime.js";
import {
  getDompurifySource,
  getFrozenClientSource,
  getFrozenPdfJsSource,
  getFrozenPdfWorkerSource,
  getFrozenStylesheet,
} from "./snapshot-runtime.js";
import { currentCanvasRuntime, loadCanvasRuntime, warmCanvasRuntime } from "./canvas-runtime-loader.js";
import { githubInput, isFolderPath } from "./github/input.js";
import { mountWebShell } from "./shell/shell.js";
import {
  autoGrowTextarea,
  formatRelativeDate,
  isAuthLikeError,
  isEditableTarget,
  isMarkdownFile,
  isPdfFile,
  isRabbitholeFile,
  isSingleHttpUrl,
  isSnapshotFile,
  safeLocalStorageGet,
  safeLocalStorageSet,
} from "./app/utilities.js";

const LAST_HOLE_KEY = "rh-last-hole";
const TO_LEARN_CLOSED_KEY = "rh-to-learn-closed";

// Served by the self-hosted server: documents live there and an admin key
// unlocks editing. Otherwise this is the local IndexedDB + own-key app.
const serverHost = document.querySelector('meta[name="rh-host"]')?.getAttribute("content") === "server";
/** @type {typeof import("./server-model.js") | null} */
let serverRuntime = null;
/** @type {ReturnType<typeof import("./server-host.js").createServerSession> | null} */
let serverSession = null;
/** @type {((text: string) => string) | null} */
let translateUiLabel = null;
/** @type {((root: ParentNode | null) => void) | null} */
let localizeUiSubtree = null;
/** @type {IdbStore | import("./store/remote-store.js").RemoteStore} */
let store;
let serverModel = null;
const transition = task => serverModel ? serverModel.run(task).catch(serverModel.blocked) : task();
/** @type {Promise<ReturnType<typeof import("./library.js").createLibrary>>} */
let libraryReady;
function getLibrary() {
  return libraryReady ||= import("./library.js").then(({ createLibrary }) => createLibrary(store));
}
// ⌘K reaches past the open document: the other documents are read in the
// background the first time it opens and stay cached until they change.
const crossSearch = {
  canAsk: canShare,
  async ask(question, trigger, comparison = null) {
    const owner = currentHost;
    const origin = store;
    const canWrite = () => canShare() && currentHost === owner && store === origin;
    const { askLibrary } = await import("./related/answer-panel.js");
    if (!canWrite() || !trigger.isConnected || trigger.closest("[hidden]")) return;
    askLibrary({ question, trigger, comparison, canWrite, server: serverHost && !serverSession?.localOnly, navigate: openHoleAt,
      async getProvider() {
        await loadWorkspaceRuntime();
        return generationReady() && canWrite() ? providerForSettings(loadSettings()) : null;
      },
      async searchIndex() {
        await currentUi?.flush();
        await owner?.flushSave();
        return (await getLibrary()).searchIndex();
      },
      async save(title, markdown, links, signal) {
        const runtime = await loadWorkspaceRuntime();
        if (!canWrite() || signal.aborted) return;
        const hole = runtime.createHoleFromMarkdown({ title, markdown });
        hole.nodes[0].extensions.knowledge_links = links;
        await store.saveHole(hole);
        // An in-flight store write can finish after Escape. Keep the saved
        // document, but never take the reader away from their current page.
        if (!canWrite()) return;
        if (signal.aborted) await renderRail();
        else await startHole(hole);
      },
    });
  },
  commandLabel: (name) => name,
  searchIndex: async () => (await getLibrary()).searchIndex(),
  currentHoleId: () => currentHoleId,
  open: (holeId, nodeId) => { void openHoleAt(holeId, nodeId); },
};
let currentHost = null;
let currentHoleId = null;
let currentUi = null;
let currentAssetLease = null;
const serverEditor = () => !!(serverSession && currentHost?.store.documentId && canShare());
const editingId = () => serverEditor() ? currentHost.store.documentId : currentHoleId;

const navigation = createNavigation({
  capture: () => {
    if (graphView && !currentHoleId) return { graph: graphView.snapshot() };
    if (currentUi && currentHoleId) return { view: currentCanvasRuntime()?.captureViewState({ framing: true }) };
    return null;
  },
  flush: async () => {
    if (serverEditor()) return serverModel.flushChanges().catch(serverModel.blocked);
    await currentUi?.flush();
    await currentHost?.flushSave();
  },
  load: id => store.loadHole(id),
  mount: (hole, options, commit) => transition(async () => {
    if (serverModel && !serverModel.owns(hole)) {
      hole = await store.loadHole(hole.hole_id);
      if (!hole) return;
      options = { ...options, beginAnswer: false };
    }
    await mountHole(hole, options, commit);
  }),
  home: commit => transition(async () => {
    if (!await disposeCurrentHole(false, commit)) return;
    resetHoleSurface();
    await showHome();
  }),
  missing: () => showToast({ message: "这篇文档已不存在。" }),
});
const startHole = navigation.show;
let railOpen = false;
let blankZoom = 1;
let composerDialog = null;
let repositoryRequest = null;
let disposeRepository = null;
let settingsController = null;
let settingsRuntimePromise = null;
let settingsWarmScheduled = false;
let workspaceRuntimePromise = null;
let loadedWorkspaceRuntime = null;
let workspaceWarmScheduled = false;
let graphView = null;
let disposeHomePalette = null;
let graphToken = 0;
let graphJob;
let composerPath = "";
// "改为提问" pins the field to a question until its text reads as something
// else again (the kind it overrode is remembered here).
let composerForcedAsk = "";
let lastHoleCount = 0;
let railSummaries = null;
let toastNotice = null;
let currentPdfTranscriptionCapability = { available: false, status: "checking", model: "", reason: "Checking PDF transcription support…" };
let pdfTranscriptionCheckToken = 0;
const injectedAutoTidyClock = window.__rabbitholeTest?.autoTidyClock || null;

applyInitialWebTheme();

boot().catch((err) => {
  document.body.innerHTML = `<main class="web-fatal"><h1>Return Zero</h1><p>${escapeHtml(err?.message || String(err))}</p></main>`;
});

async function boot() {
  const languageReady = import("./settings/interface.js");
  let localListing = null;
  if (serverHost) {
    serverRuntime = await import("./server-model.js");
    serverSession = serverRuntime.createServerSession();
  } else {
    store = new IdbStore();
    // Read local summaries while the language module and shell load. Keep
    // rendering independent of IDB, and propagate errors at the normal await.
    localListing = store.listHoles();
    void localListing.catch(() => {});
  }
  const serverStatusReady = serverSession?.refresh().then(() => {
    serverModel = serverRuntime.createServerModel({
      session: serverSession, capture: /^\/add\/?$/.test(location.pathname), showToast,
      current: () => ({ host: currentHost, ui: currentUi, id: currentHoleId, controller: settingsController,
        view: currentUi && currentCanvasRuntime()?.captureViewState({ framing: true }) }),
      publish: next => { store = next; libraryReady = null; },
      mount: mountHole, home: showHome,
      refresh: () => { refreshCurrentProvider(); syncGenerationSetupUi(); },
      onSearch: () => { if (currentHoleId || graphView) currentCanvasRuntime()?.togglePalette(); },
    });
  });
  const languageUi = await languageReady;
  translateUiLabel = languageUi.commandLabel;
  localizeUiSubtree = languageUi.localizeSubtree;
  languageUi.initInterface(() => {
    refreshCurrentProvider();
    currentCanvasRuntime()?.refreshFooters();
    if (railSummaries) void renderRail({ refresh: false });
  });
  crossSearch.commandLabel = languageUi.commandLabel;
  // /add is the phone capture page: one field, no canvas.
  // Loaded only there, so the canvas's first load carries none of it.
  if (serverSession && /^\/add\/?$/.test(location.pathname)) {
    const [{ mountCapturePage }] = await Promise.all([import("./capture-page.js"), serverStatusReady]);
    document.body.classList.add("web-app", "rh-server");
    mountCapturePage({ session: serverSession, store, loadRuntime: loadWorkspaceRuntime });
    return;
  }
  document.body.classList.add("web-app", "web-blank-canvas");
  renderShell();
  if (serverStatusReady) await serverStatusReady;
  initAppChrome();
  initComposer();
  initGlobalDrops();
  if (serverModel) toastNotice = serverModel.init(toastNotice, id => {
    navigation.adoptCopy(id);
    currentHoleId = id;
    safeLocalStorageSet(LAST_HOLE_KEY, id);
    return renderRail();
  });

  const summariesPromise = (localListing || store.listHoles()).then((summaries) => {
    railSummaries = summaries;
    lastHoleCount = summaries.length;
    return summaries;
  });
  const initial = await chooseInitialHole(summariesPromise);
  if (initial) void Promise.all([loadCanvasRuntime(), loadWorkspaceRuntime()]);
  const summaries = await summariesPromise;
  await renderRail({ refresh: false });
  if (initial) {
    await startHole(initial, { replace: true, focusNodeId: cardFromHash() });
  } else {
    // The summaries were just listed: home needs no second read to choose
    // between the blank start and the graph.
    await showHome(summaries);
    if (summaries.length || generationReady()) {
      warmCanvasRuntime();
      warmWorkspaceRuntime();
    }
  }
  warmSettingsRuntime();
  installTestSeam({
    store,
    currentHoleId: () => currentHoleId,
    createDocument: createFromComposerDocument,
    waitForCanvasViewSettled: async () => (await loadCanvasRuntime()).whenViewAnimationSettled(),
    selectionAnchorClipBounds: async (element) => {
      const runtime = await loadCanvasRuntime();
      return runtime.anchorClipBounds(element, runtime.overlayViewportRect());
    },
    exportSnapshot: async () => {
      const runtime = await loadCanvasRuntime();
      return runtime.buildSnapshotHtml(await runtime.buildSnapshotProjection());
    },
    exportPortable: async () => {
      await (await loadCanvasRuntime()).flushPendingSaves();
      await currentHost?.flushSave();
      return (await loadWorkspaceRuntime()).buildRabbitholeExport(store, editingId());
    },
    autoTidyClock: injectedAutoTidyClock,
  });
}

function renderShell() {
  toastNotice = mountWebShell();
  railOpen = false;
  applyRailState();
}

async function chooseInitialHole(summariesPromise = store.listHoles()) {
  // An address that names a document opens it; every other address is home:
  // the knowledge graph, or the blank start when there is nothing to map yet.
  const pathHole = holeIdFromPathname(location.pathname);
  if (pathHole) {
    return store.loadHole(pathHole);
  }
  await summariesPromise;
  return null;
}

function initAppChrome() {
  // Candidate selection belongs to the IME. Keep these keystrokes out of
  // capture-phase dialog shortcuts as well as the focused editor's actions.
  // Do not prevent the browser's default or interfere with input events.
  window.addEventListener("keydown", (event) => {
    if (isComposingText(event) && isTypingTarget(event)) event.stopPropagation();
  }, true);
  const rail = document.getElementById("web-rail");
  window.addEventListener("resize", syncRailPosition, { passive: true });
  window.addEventListener("popstate", () => { void navigation.restore(); });
  // Pairing often lands in a second tab (the terminal link opens a fresh one).
  // Settings are shared through localStorage, so let a tab that is sitting on
  // the "waiting to pair" panel advance the moment another tab pairs.
  window.addEventListener("storage", (event) => {
    if (serverModel || event.key !== SETTINGS_KEY) return;
    refreshCurrentProvider();
    syncGenerationSetupUi();
    settingsController?.syncProvider();
  });
  window.addEventListener("hashchange", () => {
    const card = cardFromHash();
    if (card) {
      const holeId = holeIdFromPathname(location.pathname);
      if (holeId) void openHoleAt(holeId, card);
      return;
    }
  });
  function flushHidden() {
    // UI node/view updates have their own short debounce before they reach the
    // direct host. Start that flush first so flushSave captures the newest
    // state synchronously, then keep IndexedDB open until both writes settle.
    const uiFlush = currentUi?.flush();
    const hostFlush = currentHost?.flushSave();
    return Promise.allSettled([uiFlush, hostFlush].filter(Boolean));
  }
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") void flushHidden();
  });
  window.addEventListener("pagehide", () => {
    void flushHidden().finally(() => store.close());
  });
  document.getElementById("t-rail")?.addEventListener("click", () => toggleRail());
  document.getElementById("t-new")?.addEventListener("click", (event) => requestNewRabbithole({ source: "button", trigger: /** @type {HTMLElement} */ (event.currentTarget) }));
  // The brand mark is the way home: the knowledge graph of every document.
  const project = document.getElementById("t-project");
  project?.addEventListener("click", (event) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey) window.open("/", "_blank", "noopener");
    else void goHome();
  });
  project?.addEventListener("auxclick", (event) => {
    if (event.button === 1) window.open("/", "_blank", "noopener");
  });
  const settingsTrigger = document.getElementById("t-settings");
  /* BYOK is a property of this host, not of the product: the shared sheet ships
     Appearance everywhere and the web app registers Model on top of it. The
     gear itself is wired by the sheet, in both hosts. */
  const localize = (root) => localizeUiSubtree?.(root);
  const label = (text) => translateUiLabel ? translateUiLabel(text) : text;
  function mountWebAppearance(host) {
    const staging = document.createElement("div");
    const disposeBase = mountAppearance(staging, { mountLanguageSettings });
    const status = document.createElement("div");
    status.setAttribute("role", "status");
    const message = document.createTextNode("");
    status.append(message);
    status.insertAdjacentHTML("beforeend", buttonMarkup({ bare: true, className: "composer-ghost", label: "Retry", hidden: true }));
    const retry = status.querySelector("button");
    host.replaceChildren(staging, status);
    let cancelled = false;
    let retryLoad = null;
    let retryCount = 0;
    retry.onclick = () => {
      if (retryCount >= 1) return;
      retryCount += 1;
      retryLoad?.();
    };
    const disposeReading = mountReadingSettings(staging, {
      onLoading: () => {
        status.setAttribute("role", "status");
        message.textContent = label("Loading typography…");
        retry.hidden = true;
      },
      onReady: () => {
        if (cancelled) return;
        localize(staging);
        status.remove();
      },
      onError: (retryAgain) => {
        if (cancelled) return;
        retryLoad = () => retryAgain(true);
        status.setAttribute("role", "alert");
        message.textContent = retryCount >= 1
          ? label("Check your network and refresh later.")
          : label("Typography failed to load.");
        retry.hidden = retryCount >= 1;
      },
    });
    mountFooterSettings(staging);
    return () => {
      cancelled = true;
      disposeReading?.();
      disposeBase?.();
    };
  }
  registerSettingsSection({ id: "appearance", label: "Appearance", order: 0, mount: mountWebAppearance });
  if (serverSession) {
    registerSettingsSection(serverRuntime.serverSettingsSection({ session: serverSession, localize }));
    registerSettingsSection(serverRuntime.serverModelSettingsSection({
      session: serverSession,
      mountByokPane: mountModelSettings,
      actions: serverModel.actions,
      subscribeSource: serverModel.subscribeSource,
      localize,
    }));
  } else {
    registerSettingsSection({ id: "model", label: "Model", order: 10, mount: mountModelSettings });
  }
  initReading();
  initSettingsSheet({
    hostLabel: serverSession ? "Server" : "Web",
    productName: "Return Zero",
    translateLabel: (text) => translateUiLabel ? translateUiLabel(text) : text,
    localizeElement: localize,
  });
  settingsTrigger?.addEventListener("pointerenter", warmSettingsRuntime, { passive: true });
  settingsTrigger?.addEventListener("focus", warmSettingsRuntime, { passive: true });
  document.getElementById("blank-start-new")?.addEventListener("click", (event) => requestNewRabbithole({ source: "button", trigger: /** @type {HTMLElement} */ (event.currentTarget) }));
  document.getElementById("blank-start-setup")?.addEventListener("click", (event) => openModelSetup({ trigger: /** @type {HTMLElement} */ (event.currentTarget) }));
  syncGenerationSetupUi();
  rail?.addEventListener("click", async (event) => {
    if (closestEl(event.target, "button.rail-head")) {
      safeLocalStorageSet(TO_LEARN_CLOSED_KEY, isToLearnOpen() ? "1" : "");
      void renderRail({ refresh: false });
      return;
    }
    const row = closestEl(event.target, ".rail-row");
    if (!row) return;
    const id = row.dataset.hole;
    if (closestEl(event.target, ".rail-delete")) {
      event.preventDefault();
      event.stopPropagation();
      await deleteDocument(id);
      return;
    }
    if (closestEl(event.target, ".rail-open")) {
      event.preventDefault();
      if (!id || id === currentHoleId) return;
      await navigation.open(id);
    }
  });
  rail?.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    // Contain Escape to the rail: the canvas client's document-level handler
    // treats a loose Escape as "open the reader".
    event.stopPropagation();
    setRailOpen(false);
  });
  document.getElementById("t-theme")?.addEventListener("click", () => {
    // A live hole wires the same button inside the canvas client.
    if (currentHoleId) return;
    toggleTheme();
  });
  document.getElementById("t-zin")?.addEventListener("click", () => {
    if (!currentHoleId) graphView ? graphView.zoomBy(1.15) : setBlankZoom(blankZoom * 1.15);
  });
  document.getElementById("t-zout")?.addEventListener("click", () => {
    if (!currentHoleId) graphView ? graphView.zoomBy(0.87) : setBlankZoom(blankZoom * 0.87);
  });
  document.getElementById("zoom-label")?.addEventListener("click", () => {
    if (!currentHoleId) graphView ? graphView.resetZoom() : setBlankZoom(1);
  });
  document.addEventListener("keydown", (event) => {
    // With a document open, its own chrome owns ⌘K; at home the graph does.
    if ((event.metaKey || event.ctrlKey) && (event.key === "k" || event.key === "K") && !currentHoleId && graphView) {
      event.preventDefault();
      currentCanvasRuntime()?.togglePalette();
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey || isEditableTarget(event.target)) return;
    if (event.key === "n" || event.key === "N") {
      event.preventDefault();
      const trigger = document.getElementById("blank-start-new")?.offsetParent !== null
        ? document.getElementById("blank-start-new")
        : document.getElementById("t-new");
      requestNewRabbithole({ source: "keyboard", trigger });
    } else if (event.key === "s" || event.key === "S") {
      event.preventDefault();
      toggleRail();
    } else if (event.key === "m" || event.key === "M") {
      event.preventDefault();
      void goHome();
    }
  });
}

/* ---- home: the knowledge graph ------------------------------------------ */

function goHome() {
  return currentHoleId ? navigation.graph() : showHome();
}

async function showHome(listed = null) {
  const summaries = listed || await store.listHoles();
  railSummaries = summaries;
  lastHoleCount = summaries.length;
  if (currentHoleId) return;
  if (!summaries.length) {
    hideGraph();
    showBlankCanvas();
    return;
  }
  await showGraph();
}

async function showGraph() {
  const token = ++graphToken;
  showBlankCanvas({ graph: true });
  const stage = document.getElementById("graph");
  document.body.classList.add("web-graph");
  stage.hidden = false;
  graphJob?.abort();
  const job = graphJob = new AbortController();
  const [docs, { mountGraph, prepareGraph }] = await Promise.all([getLibrary().then(library => library.graphDocs()), import("./graph/graph.js")]);
  if (job.signal.aborted) return;
  const layout = await prepareGraph(docs, job.signal);
  if (!layout || token !== graphToken || currentHoleId) return;
  graphView?.dispose();
  navigation.registerGraph();
  graphView = mountGraph({
    container: stage,
    docs, layout,
    initialView: history.state?.graph,
    onOpen: (holeId, nodeId, passage) => openHoleAt(holeId, nodeId, passage),
    onViewChange: (scale) => {
      const label = document.getElementById("zoom-label");
      if (label && !currentHoleId) label.textContent = `${Math.round(scale * 100)}%`;
    },
  });
  void renderRail({ refresh: false });
  // Home has no document of its own, so ⌘K searches the whole library.
  const runtime = await loadCanvasRuntime();
  // The graph refresh after unlocking can finish after the reader has
  // already opened search. Reinitializing it would discard their query.
  if (token !== graphToken || currentHoleId || (disposeHomePalette && !isVisitor())) return;
  disposeHomePalette = runtime.initPalette({ standalone: true, crossSearch });
}

function hideGraph() {
  disposeHomePalette?.();
  disposeHomePalette = null;
  graphToken++;
  graphJob?.abort();
  graphJob = null;
  graphView?.dispose();
  graphView = null;
  document.body.classList.remove("web-graph");
  const stage = document.getElementById("graph");
  if (stage) stage.hidden = true;
}

/** Open a document and bring one of its cards to the front. */
async function openHoleAt(holeId, nodeId, passage = "") {
  if (holeId !== currentHoleId) {
    const from = currentHoleId;
    await navigation.open(holeId, { focusNodeId: nodeId, passage });
    if (from && currentHoleId === holeId) {
      const en = document.documentElement.lang === "en";
      showToast({ message: en ? "Opened linked document" : "已跳转到关联文档", actionLabel: en ? "Go back" : "返回原文",
        onAction: () => { if (currentHoleId === holeId) history.back(); } });
    }
    return;
  }
  await focusCard(nodeId, passage);
}

async function focusCard(nodeId, passage = "") {
  if (!nodeId) return;
  const ui = currentUi;
  await (await loadCanvasRuntime()).whenViewAnimationSettled();
  await new Promise((resolve) => requestAnimationFrame(resolve));
  if (ui !== currentUi || !currentUi) return;
  if (!currentUi.focusNode(nodeId)) {
    showToast({ message: "这张卡片已不存在。" });
    return;
  }
  if (passage) {
    const runtime = await loadCanvasRuntime();
    await runtime.whenViewAnimationSettled();
    if (ui === currentUi) runtime.revealPassage(nodeId, passage);
  }
}

/** A card link carries its card in the fragment: /<hole>#card=<node>. It is
    taken once, so the next document opened does not inherit it. */
function cardFromHash() {
  const params = new URLSearchParams(String(location.hash || "").replace(/^#/, ""));
  const card = params.get("card") || "";
  if (!card) return "";
  params.delete("card");
  params.delete("cite");
  const rest = params.toString();
  history.replaceState(history.state, "", `${location.pathname}${location.search}${rest ? `#${rest}` : ""}`);
  return card;
}

function initComposer() {
  const modal = document.getElementById("composer-modal");
  const input = /** @type {HTMLTextAreaElement} */ (document.getElementById("composer-input"));
  const primary = document.getElementById("composer-primary");
  const fileInput = /** @type {HTMLInputElement} */ (document.getElementById("file-md"));
  const hint = document.getElementById("composer-hint");

  input.addEventListener("input", () => {
    cancelRepository();
    const detected = detectComposerKind(input.value);
    if (composerForcedAsk && detected !== composerForcedAsk) composerForcedAsk = "";
    syncComposerKind();
  });
  input.addEventListener("keydown", (event) => {
    // A question or a link goes on Enter; a document keeps Enter for new
    // lines and goes on Ctrl/⌘+Enter.
    const command = event.metaKey || event.ctrlKey;
    if (!isSubmitEnter(event) && !(command && event.key === "Enter")) return;
    if (composerPath === "paste" && !command) return;
    event.preventDefault();
    runComposer();
  });
  primary.addEventListener("click", runComposer);
  hint.addEventListener("click", (event) => {
    if (!closestEl(event.target, "[data-composer-as-ask]")) return;
    cancelRepository();
    composerForcedAsk = detectComposerKind(input.value);
    syncComposerKind();
    input.focus({ preventScroll: true });
  });
  document.getElementById("composer-file").addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", async () => {
    const file = fileInput.files?.[0];
    if (file) await createFromFile(file);
    fileInput.value = "";
  });
  for (const type of ["dragenter", "dragover"]) {
    modal.addEventListener(type, (event) => {
      event.preventDefault();
      modal.classList.add("dragging");
      syncComposerKind();
    });
  }
  for (const type of ["dragleave", "drop"]) {
    modal.addEventListener(type, (event) => {
      event.preventDefault();
      modal.classList.remove("dragging");
      syncComposerKind();
    });
  }
  modal.addEventListener("drop", async (event) => {
    const file = /** @type {DragEvent} */ (event).dataTransfer?.files?.[0];
    if (file) await createFromFile(file);
  });
}

/** What a start-field value reads as: empty, a question, a link, or a document. */
function detectComposerKind(value) {
  const text = String(value || "").trim();
  if (!text) return "empty";
  if (isFolderPath(text)) return "folder";
  if (githubInput(text)) return "github";
  if (isSingleHttpUrl(text)) return "url";
  if (text.length > 280 || /\n\s*\n/.test(text) || /^#{1,6}\s/m.test(text) || text.split("\n").length > 3) return "paste";
  return "ask";
}

const COMPOSER_KINDS = {
  empty: { hint: "可拖入 PDF 或 Markdown", primary: "开始", title: "" },
  ask: { hint: "可拖入 PDF 或 Markdown", primary: "提问", title: "提问（Enter）· 换行（Shift+Enter）" },
  folder: { hint: "浏览器无法直接读取路径，请选择项目目录", primary: "选择文件夹", title: "选择本地仓库（Enter）" },
  github: { hint: "仅限公开仓库，可在链接后提问", primary: "读源码", title: "按固定版本阅读公开源码（Enter）" },
  url: { hint: "", primary: "导入网页", title: "导入网页（Enter）" },
  paste: { hint: "识别为长文，直接导入", primary: "导入文档", title: "导入文档（Ctrl/⌘+Enter）" },
};

function syncComposerKind() {
  const input = /** @type {HTMLTextAreaElement} */ (document.getElementById("composer-input"));
  const card = document.getElementById("composer-card");
  const hint = document.getElementById("composer-hint");
  const primary = /** @type {HTMLButtonElement} */ (document.getElementById("composer-primary"));
  const detected = detectComposerKind(input.value);
  const kind = composerForcedAsk && detected !== "empty" ? "ask" : detected;
  composerPath = kind === "empty" ? "" : kind;
  const config = COMPOSER_KINDS[kind];
  if (kind === "empty") card.removeAttribute("data-path");
  else card.dataset.path = kind;
  input.spellcheck = kind !== "url";
  if (document.getElementById("composer-modal").classList.contains("dragging")) {
    hint.textContent = "松开即导入";
  } else if (kind === "url" || kind === "paste" || kind === "github") {
    hint.innerHTML = `${config.hint ? `<span>${escapeHtml(config.hint)}</span> · ` : ""}${buttonMarkup({ bare: true, className: "composer-hint-action", label: "改为提问", dataAttrs: { composerAsAsk: "" } })}`;
  } else {
    hint.textContent = config.hint;
  }
  primary.textContent = config.primary;
  primary.title = config.title;
  primary.disabled = kind === "empty" || !!repositoryRequest;
  autoGrowTextarea(input, composerInputMaxHeight());
}

function initGlobalDrops() {
  const viewport = document.getElementById("viewport");
  for (const type of ["dragenter", "dragover"]) {
    viewport.addEventListener(type, (event) => {
      if (currentHoleId || !/** @type {DragEvent} */ (event).dataTransfer?.types?.includes("Files")) return;
      event.preventDefault();
      if (generationReady()) document.body.classList.add("blank-dragging");
    });
  }
  for (const type of ["dragleave", "drop"]) {
    viewport.addEventListener(type, (event) => {
      if (currentHoleId) return;
      event.preventDefault();
      document.body.classList.remove("blank-dragging");
    });
  }
  viewport.addEventListener("drop", async (event) => {
    if (currentHoleId) return;
    const file = /** @type {DragEvent} */ (event).dataTransfer?.files?.[0];
    if (!file) return;
    if (isVisitor()) return;
    if (!generationReady()) {
      openModelSetup({ trigger: document.getElementById("blank-start-setup") });
      return;
    }
    openComposer({ source: "drop" });
    await createFromFile(file);
  });
}

/** @param {{source?: string, value?: string, trigger?: HTMLElement | null}} [options] */
function requestNewRabbithole({ source = "button", value = "", trigger } = {}) {
  if (isVisitor()) return;
  if (!generationReady()) {
    openModelSetup({ trigger });
    return;
  }
  openComposer({ source, value, trigger });
}

/** @param {{trigger?: HTMLElement | null, status?: string, onReady?: Function | null}} [options] */
async function openModelSetup({ trigger, status = "", onReady = null } = {}) {
  if (serverSession && !isByokActive()) {
    openSettingsSheet({ section: "model", trigger: trigger || document.getElementById("t-settings") });
    return;
  }
  const blankSetup = document.getElementById("blank-start-setup");
  const safeTrigger = trigger instanceof HTMLButtonElement && trigger.disabled ? (blankSetup?.offsetParent !== null ? blankSetup : document.getElementById("t-settings")) : trigger;
  const controller = await loadSettingsController();
  controller.open({ trigger: safeTrigger || document.getElementById("t-settings"), purpose: status ? "recovery" : "setup", status, onReady });
}

function syncGenerationSetupUi() {
  const setup = serverSession ? { ready: generationReady() } : getGenerationSetupStatus();
  const blankNew = document.getElementById("blank-start-new");
  const blankNewWrap = document.getElementById("blank-start-new-wrap");
  const setupButton = document.getElementById("blank-start-setup");
  const status = document.getElementById("blank-start-status");
  if (blankNew) {
    if (setup.ready) blankNew.removeAttribute("aria-describedby");
    else blankNew.setAttribute("aria-describedby", "blank-start-status");
  }
  if (blankNewWrap) blankNewWrap.toggleAttribute("data-setup-required", !setup.ready);
  if (setupButton) setupButton.hidden = setup.ready;
  if (status) status.hidden = setup.ready;
}

/** @param {{source?: string, value?: string, trigger?: HTMLElement | null}} [options] */
function openComposer({ source = "button", value = "", trigger } = {}) {
  if (isVisitor()) return;
  if (!generationReady()) {
    openModelSetup({ trigger });
    return;
  }
  const modal = document.getElementById("composer-modal");
  const input = /** @type {HTMLTextAreaElement} */ (document.getElementById("composer-input"));
  const card = document.getElementById("composer-card");

  setIngestStatus("");
  composerForcedAsk = "";
  input.value = value;
  syncComposerKind();
  document.getElementById("blank-start").hidden = true;
  composerDialog?.close("programmatic", { restoreFocus: false });
  composerDialog = openDialog({
    backdrop: modal,
    dialog: card,
    labelledby: "composer-title",
    trigger,
    initialFocus: input,
    onClose: finishClosingComposer,
  });
}

function finishClosingComposer() {
  cancelRepository();
  const modal = document.getElementById("composer-modal");
  modal.hidden = true;
  modal.classList.remove("dragging");
  composerDialog = null;
  if (!currentHoleId && lastHoleCount === 0) {
    document.getElementById("blank-start").hidden = false;
  }
}

async function runComposer() {
  const input = /** @type {HTMLTextAreaElement} */ (document.getElementById("composer-input"));
  const value = input.value.trim();
  if (repositoryRequest || isVisitor()) return;
  if (composerPath === "folder") return chooseRepositoryFolder();
  if (composerPath === "github") return createFromRepository(githubInput(value));
  if (composerPath === "url") return createFromUrl(value);
  if (composerPath === "ask") return createFromAsk(value);
  if (composerPath === "paste") return createFromComposerDocument(input.value);
  setIngestStatus("先输入一个问题、链接或文本。", "error");
}

function cancelRepository() {
  if (!repositoryRequest) return;
  repositoryRequest.abort();
  repositoryRequest = null;
  setIngestStatus("");
}

function projectVisibility() {
  if (document.documentElement.lang === "en") return serverSession && !serverSession.localOnly
    ? "Quoted code will be visible to visitors." : "Check for private data before sending.";
  return serverSession && !serverSession.localOnly ? "回答中引用的源码对访客公开。" : "发送前请检查私密内容。";
}

async function chooseRepositoryFolder() {
  if (!canShare() || repositoryRequest) return;
  const dialog = composerDialog;
  const origin = store;
  const path = composerPath;
  const active = () => dialog === composerDialog && origin === store && canShare() && path === composerPath && !repositoryRequest;
  setIngestStatus("");
  if (typeof window["showDirectoryPicker"] === "function") {
    try {
      const directory = await window["showDirectoryPicker"]({ mode: "read" });
      if (active()) await createFromRepository({ directory });
    } catch (error) {
      if (active() && error?.name !== "AbortError") setIngestStatus("无法读取目录，请重新选择。", "error");
    }
    return;
  }
  const picker = document.createElement("input");
  picker.type = "file";
  if (!("webkitdirectory" in picker)) {
    setIngestStatus("此浏览器不支持目录选择。", "error");
    return;
  }
  picker.webkitdirectory = true;
  picker.onchange = () => {
    if (active() && picker.files?.length) void createFromRepository({ files: picker.files });
  };
  picker.click();
}

async function createFromRepository(input) {
  if (!input) return;
  const origin = store;
  const controller = new AbortController();
  const signal = controller.signal;
  repositoryRequest = controller;
  syncComposerKind();
  try {
    const [runtime, { studyRepository, studyFolder }] = await Promise.all([loadWorkspaceRuntime(), import("./github/study.js")]);
    signal.throwIfAborted();
    const provider = providerForSettings(loadSettings());
    if (!provider) throw new Error("请先配置可用的模型。");
    const progress = (message) => { if (!signal.aborted) setIngestStatus(message, "busy"); };
    const local = input.directory || input.files;
    let scan;
    if (input.directory) {
      progress("正在本机查找项目入口和清单…");
      const { searchProject } = await import("./github/local-project.js");
      scan = await searchProject(input.directory, [], "", signal);
    }
    const result = local
      ? await studyFolder(scan || input.files, { provider, signal, progress, confirmFiles: async (_names, sources) => {
        if (origin !== store || !canShare()) return false;
        const { previewSources } = await import("./github/local-project-ui.js");
        const choice = await previewSources(sources, { signal, visibility: projectVisibility() });
        return choice === "send" && origin === store && canShare();
      } })
      : await studyRepository(input, { provider, signal, progress,
        serverFetch: serverSession ? runtime.createServerFetch(() => serverSession.authHeaders()) : null });
    signal.throwIfAborted();
    if (!result) return setIngestStatus("");
    if (isVisitor() || origin !== store) return;
    const hole = runtime.createHoleFromMarkdown({ markdown: result.markdown, baseUrl: result.baseUrl });
    if (local) hole.nodes[0].extensions.local_project = { version: 1 };
    if (result.source) hole.nodes[0].extensions.github = result.source;
    if (input.question) hole.nodes[0].extensions.study = { goal: input.question.slice(0, 800) };
    await store.saveHole(hole);
    signal.throwIfAborted();
    if (input.directory && origin === store && canShare()) {
      const { linkProject } = await import("./github/local-project.js");
      await linkProject(hole.hole_id, input.directory, scan.index).catch(() => showToast({ message: "导读已保存，目录未关联。" }));
    }
    signal.throwIfAborted();
    if (origin !== store || !canShare()) return;
    await startHole(hole);
  } catch (error) {
    if (!signal.aborted) setIngestStatus(`读取仓库失败。${error.message || error}`, "error");
  } finally {
    if (repositoryRequest === controller) {
      repositoryRequest = null;
      syncComposerKind();
    }
  }
}

async function createFromComposerDocument(markdown) {
  if (!String(markdown || "").trim()) {
    setIngestStatus("Paste a document first.", "error");
    return;
  }
  try {
    const hole = await storeDocument({
      title: "",
      markdown,
    });
    setIngestStatus("");
    await startHole(await store.loadHole(hole.hole_id) || hole);
  } catch (err) {
    setIngestStatus(`Document import failed. ${err?.message || String(err)}`, "error");
  }
}

async function createFromAsk(question) {
  if (!question) {
    setIngestStatus("Ask a question first.", "error");
    return;
  }
  const origin = store;
  const action = () => createFromAsk(question);

  try {
    setIngestStatus("Creating document…", "busy");
    const hole = (await loadWorkspaceRuntime()).createPendingHoleFromQuestion(question);
    if (origin !== store) throw new Error("Model source changed.");
    await origin.saveHole(hole);
    setIngestStatus("Opening document…", "busy");
    await startHole(await store.loadHole(hole.hole_id) || hole, { beginAnswer: true });
  } catch (err) {
    const message = err?.message || String(err);
    if (isAuthLikeError(err) && !serverSession) {
      invalidateGenerationSetup();
      syncGenerationSetupUi();
      const controller = await loadSettingsController();
      controller.open({ trigger: document.getElementById("t-settings"), purpose: "recovery", status: message, onReady: action, focusKey: true });
    } else {
      setIngestStatus(`Ask failed. ${message}`, "error");
    }
  }
}

async function createFromUrl(rawUrl) {
  if (!rawUrl) {
    setIngestStatus("Enter a URL first.", "error");
    return;
  }
  try {
    setIngestStatus("Fetching URL...", "busy");
    const runtime = await loadWorkspaceRuntime();
    const { hole } = await runtime.openUrlToStoredHole({
      rawUrl,
      store,
      title: "",
      serverFetch: serverSession ? runtime.createServerFetch(() => serverSession.authHeaders()) : null,
      onProgress: (progress) => setIngestStatus(describeUrlProgress(progress), "busy"),
    });
    setIngestStatus("");
    await startHole(await store.loadHole(hole.hole_id) || hole);
  } catch (err) {
    setIngestStatus(err?.message || String(err), "error");
  }
}

/** @param {any} progress */
function describeUrlProgress(progress) {
  if (progress.phase === "fetch") return progress.via === "server" ? "Fetching the page..." : `Fetching URL via ${progress.via}...`;
  if (progress.phase === "extract") return "Reading the article...";
  if (progress.phase === "images") return `Saving images ${progress.index}/${progress.total}...`;
  if (progress.phase === "page") return `Importing PDF page ${progress.index}/${progress.total}...`;
  return "Fetching URL...";
}

async function createFromFile(file) {
  if (isVisitor()) return;
  if (isRabbitholeFile(file)) return createFromRabbitholeFile(file);
  if (isSnapshotFile(file)) return createFromSnapshotFile(file);
  if (isPdfFile(file)) return createFromPdfFile(file);
  if (!isMarkdownFile(file)) {
    setIngestStatus("Choose a markdown, PDF, .rabbithole, or snapshot HTML file.", "error");
    return;
  }
  if (file.size > 16 * 1024 * 1024) {
    setIngestStatus("Import failed: file exceeds 16 MB.", "error");
    return;
  }
  try {
    setIngestStatus("Reading markdown file...", "busy");
    const markdown = await file.text();
    const hole = await storeDocument({
      title: file.name.replace(/\.[^.]+$/, ""),
      markdown,
    });
    setIngestStatus("");
    await startHole(await store.loadHole(hole.hole_id) || hole);
  } catch (err) {
    setIngestStatus(`Markdown import failed. ${err?.message || String(err)}`, "error");
  }
}

async function createFromSnapshotFile(file) {
  try {
    setIngestStatus("Importing snapshot…", "busy");
    const imported = await (await loadWorkspaceRuntime()).importSnapshotFile(store, file, { mintHoleId: createWhimsicalHoleId });
    setIngestStatus("");
    const hole = await store.loadHole(imported.hole_id);
    if (!hole) throw new Error("Imported snapshot could not be loaded.");
    await startHole(hole);
  } catch (err) {
    setIngestStatus(err?.message || String(err), "error");
  }
}

async function createFromRabbitholeFile(file) {
  try {
    setIngestStatus("Importing document…", "busy");
    const imported = await (await loadWorkspaceRuntime()).importRabbitholeFile(store, file, { mintHoleId: createWhimsicalHoleId });
    setIngestStatus("");
    const hole = await store.loadHole(imported.hole_id);
    if (!hole) throw new Error("Imported file could not be loaded.");
    await startHole(hole);
  } catch (err) {
    setIngestStatus(err?.message || String(err), "error");
  }
}

async function createFromPdfFile(file) {
  try {
    setIngestStatus("Preparing PDF...", "busy");
    const runtime = await loadWorkspaceRuntime();
    const { hole } = await runtime.ingestPdfToStoredHole({
      source: file,
      store,
      title: "",
      onProgress: ({ page, index, total }) => {
        if (page) setIngestStatus(`Preparing page ${index} of ${total}`, "busy");
      },
    });
    setIngestStatus("");
    await startHole(await store.loadHole(hole.hole_id) || hole);
  } catch (err) {
    const runtime = await loadWorkspaceRuntime().catch(() => null);
    setIngestStatus(runtime ? runtime.describePdfImportFailure(err) : (err?.message || String(err)), "error");
  }
}

async function storeDocument({
  title = "",
  markdown = "",
  baseUrl = "",
} = {}) {
  const runtime = await loadWorkspaceRuntime();
  const hole = runtime.createHoleFromMarkdown({ title, markdown, baseUrl });
  await store.saveHole(hole);
  return hole;
}

async function mountHole(hole, { focusNodeId = "", passage = "", beginAnswer = false, keepSettings = false }, commit) {
  const [canvasRuntime, workspaceRuntime] = await Promise.all([loadCanvasRuntime(hole, !isVisitor() || isByokActive()), loadWorkspaceRuntime()]);
  if (!await disposeCurrentHole(keepSettings, commit)) return;
  resetHoleSurface();
  hideGraph();
  currentHoleId = hole.hole_id;
  document.body.classList.remove("web-blank-canvas");
  document.getElementById("blank-start").hidden = true;
  closeComposerSilently();
  safeLocalStorageSet(LAST_HOLE_KEY, hole.hole_id);

  canvasRuntime.setSnapshotHooks({
    fetchAssetBinary: async (name) => store.getAsset(currentHost.store.documentId || currentHoleId, name),
    getSnapshotHole: async () => {
      const host = currentHost;
      await host.flushSave();
      return store.loadHole(host.store.documentId || host.holeId);
    },
    getFrozenClientSource,
    getDompurifySource,
    getPdfWorkerSource: getFrozenPdfWorkerSource,
    getPdfJsSource: getFrozenPdfJsSource,
    getMermaidSource,
    getStylesheetText: getFrozenStylesheet,
  });

  if (hole.nodes?.some((node) => node?.extensions?.pdf?.version === 2 && !node.extensions.pdf.converted)) {
    await refreshPdfTranscriptionCapability();
  } else {
    currentPdfTranscriptionCapability = workspaceRuntime.pdfTranscriptionCapability(generationSettings());
  }
  const settings = loadSettings();
  const provider = providerForSettings(settings);
  const editor = workspaceRuntime.canvasEditor(store, hole, { showToast, openHoleAt, renderRail, serverModel,
    moveAssets: id => canvasRuntime.moveAssets(currentAssetLease, id) });
  const host = new workspaceRuntime.DirectRabbitholeHost({
    store: editor,
    hole,
    provider,
    providerRequiredError: providerRequiredErrorForSettings(settings),
    registerAssetUrl: (name, blob) => currentAssetLease?.register(name, blob),
    revokeAssetUrl: (name) => currentAssetLease?.revoke(name),
    onToast: (notice) => { if (currentHost === host) showToast(notice); },
    onDone: async () => {
      if (currentHost !== host) return;
      await host.flushSave();
      history.replaceState(null, "", `${pathnameForHole(editingId())}${location.hash}`);
      location.reload();
    },
    onAuthRequired: (...args) => { if (currentHost === host) return handleBranchAuthRequired(...args); },
    onRootAnswered: () => { if (currentHost === host) return renderRail(); },
    onTagsChanged: () => { if (currentHost === host) void renderRail().catch(() => {}); },
    getPdfTranscriptionCapability: () => currentPdfTranscriptionCapability,
  });
  // These documents were loaded or saved before mounting. A first scroll must
  // neither bump the shared revision nor recreate a cleared browser copy.
  if (serverSession && !beginAnswer) host.engine.fullSave = false;
  const canEdit = () => currentHost === host && !host.disposed && canShare();
  const canAsk = () => currentHost === host && !host.disposed && (!isVisitor() || (isByokActive() && byokGenerationReady()));
  currentHost = host;

  try {
    const hydration = host.hydration();
    // A visitor reads: every way to ask or edit stays hidden unless the
    // visitor explicitly enabled their own browser-local BYOK model.
    if (isVisitor() && !isByokActive()) hydration.view_only = true;
    // Only a freshly submitted root has a running provider request. Never
    // spend quota automatically when reopening an interrupted answer.
    hydration.resume_pending = !beginAnswer;
    const [library, assets] = await Promise.all([getLibrary(), workspaceRuntime.createLiveAssetData(store, hole.hole_id, canvasRuntime.registerRendererAssetName)]);
    currentAssetLease = assets;
    hydration.asset_data = currentAssetLease.data;
    hydration.asset_sizes = currentAssetLease.sizes;
    let leavingCanvas = false;
    const related = canvasRuntime.createRelated({
      host, library, store, hole, ask: crossSearch.ask,
      canWrite: canEdit,
      navigate: (id, card, excerpt) => { void openHoleAt(id, card, excerpt).catch(() => showToast({ message: "打开关联卡片失败。" })); },
    });
    const rootProject = hole.nodes.find(node => node.id === hole.root_id)?.extensions?.local_project;
    if (canEdit() && typeof window["showDirectoryPicker"] === "function" && rootProject?.version === 1) {
      const { bindLocalProject } = await import("./github/local-project-ui.js");
      if (canEdit()) disposeRepository = bindLocalProject({ host, canEdit, visibility: projectVisibility, notify: message => showToast({ message }) });
    }
    currentUi = canvasRuntime.startRabbithole(hydration, {
      zoomOutAtLimit: () => {
        if (currentHost !== host || leavingCanvas) return;
        if (document.querySelector(".body-editing,.note-editing,.note-draft,.nc-draft,#ask.visible.has-draft,.note-pop-actions.has-draft,.followup-composer.has-draft")) {
          showToast({ message: document.documentElement.lang === "en" ? "Finish editing before zooming out to the graph." : "请先完成编辑，再缩小返回大图。" });
          return;
        }
        leavingCanvas = true;
        void goHome().finally(() => { leavingCanvas = false; });
      },
      clock: injectedAutoTidyClock,
      transport: host.adapter(),
      exportPortable: exportCurrentRabbithole,
      loadMermaid: loadMermaidRuntime,
      getPdfTranscriptionCapability: () => currentPdfTranscriptionCapability,
      knownTags: () => library.tags(),
      deleteDocument: !canEdit() ? null : () => { if (canEdit()) void deleteDocument(editingId()); },
      extractBranch: !canShare() ? null : async (id, trigger) => {
        const { openBranchDialog } = await import("./branch-document.js");
        if (canEdit()) openBranchDialog({ host, store, id, trigger, canWrite: canEdit, server: serverHost && !serverSession?.localOnly, startHole });
      },
      learning: canvasRuntime.createLearning(() => canAsk() && !!host.provider, host, related, {
        canWrite: canEdit, publish: !!serverSession && !serverSession.localOnly,
        focus: id => { if (currentHost === host) void focusCard(id); },
      }),
      related,
      crossSearch,
      cardLink: (nodeId) => `${location.origin}${pathnameForHole(editingId())}#card=${encodeURIComponent(nodeId)}`,
    });
    related.references.mount();
    if (!rootProject && hole.nodes.some((node) => node.extensions?.github?.commit)) {
      const { bindRepository } = await import("./github/cards.js");
      disposeRepository = bindRepository({
        host, canWrite: canEdit,
        focus: (id) => host === currentHost ? focusCard(id) : undefined,
        serverFetch: serverSession ? workspaceRuntime.createServerFetch(() => serverSession.authHeaders()) : null,
        onError: (error) => showToast({ message: error.message || "无法展开源码。" }),
      });
    }
    const isNewRailItem = !railSummaries?.some((summary) => summary.hole_id === hole.hole_id);
    await renderRail({ refresh: isNewRailItem, firstHoleId: isNewRailItem ? hole.hole_id : null });
    if (beginAnswer && !isVisitor()) host.startRootAnswer();
    if (focusNodeId) void focusCard(focusNodeId, passage);
  } catch (error) {
    await disposeCurrentHole(keepSettings);
    throw error;
  }
}

async function disposeCurrentHole(keepSettings = false, commit = null) {
  const preflush = serverEditor();
  if (preflush) {
    await serverModel.flushChanges(true);
    // A newer navigation may have superseded this one during the save.
    if (commit && !commit()) return false;
  }
  serverModel?.leave();
  disposeRepository?.();
  disposeRepository = null;
  if (!keepSettings) settingsController?.close();
  if (currentUi) currentUi.keepSettings = keepSettings;
  closeComposerSilently();
  const ui = currentUi;
  const host = currentHost;
  const assets = currentAssetLease;
  currentUi = null;
  currentHost = null;
  currentAssetLease = null;
  currentHoleId = null;
  await loadedWorkspaceRuntime?.releaseCanvas(ui, host, assets, preflush);
  return preflush || !commit || commit();
}

function resetHoleSurface() {
  document.body.classList.remove("agent-down", "session-over", "blank-dragging", "frozen");
  const world = document.getElementById("world");
  if (world) {
    const edges = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    edges.id = "edges";
    world.replaceChildren(edges);
    world.style.transform = "";
  }
  document.getElementById("reader-main")?.replaceChildren();
}

function closeComposerSilently() {
  const modal = document.getElementById("composer-modal");
  if (modal) modal.hidden = true;
  composerDialog?.close("programmatic", { restoreFocus: false });
  composerDialog = null;
}

function showBlankCanvas({ graph = false } = {}) {
  if (!graph) hideGraph();
  currentHost = null;
  currentHoleId = null;
  document.body.classList.add("mode-canvas", "web-blank-canvas");
  const edges = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  edges.id = "edges";
  document.getElementById("world").replaceChildren(edges);
  setBlankZoom(1);
  if (!graph) history.replaceState(null, "", `${location.pathname}${location.search}${location.hash}`);
  document.getElementById("blank-start").hidden = graph;
  syncGenerationSetupUi();
}

async function exportCurrentRabbithole() {
  await (await loadCanvasRuntime()).flushPendingSaves();
  await currentHost?.flushSave();
  if (!currentHoleId) throw new Error("Open a document to export it.");
  const runtime = await loadWorkspaceRuntime();
  const payload = await runtime.downloadRabbitholeExport(store, currentHost?.store.documentId || currentHoleId);
  return { filename: runtime.rabbitholeFilename(payload.hole?.title), payload };
}

async function renderRail({ refresh = true, firstHoleId = null } = {}) {
  const rail = document.getElementById("web-rail");
  if (!rail) return;
  if (refresh || !railSummaries) railSummaries = await store.listHoles();
  const summaries = firstHoleId
    ? [...railSummaries].sort((a, b) => Number(b.hole_id === firstHoleId) - Number(a.hole_id === firstHoleId))
    : railSummaries;
  lastHoleCount = summaries.length;
  let inner = rail.querySelector(":scope > .rail-inner");
  let list = inner?.querySelector(":scope > .rail-list");
  if (!inner || !list) {
    inner = document.createElement("div"); inner.className = "rail-inner";
    list = document.createElement("div"); list.className = "rail-list"; list.id = "rail-list";
    inner.appendChild(list); rail.replaceChildren(inner);
  }
  const rows = new Map(Array.from(/** @type {NodeListOf<HTMLElement>} */ (list.querySelectorAll(".rail-row")), (row) => [row.dataset.hole, row]));
  const formats = {};
  const toLearn = [], recent = [];
  for (const summary of summaries) {
    const row = rows.get(summary.hole_id) || createRailRow(summary.hole_id);
    patchRailRow(row, summary, formats);
    (summary.tags?.some(isToLearnTag) ? toLearn : recent).push(row);
  }
  // Documents not started yet wait in their own group. Without any, the list
  // stays one plain list with no headings.
  const next = !toLearn.length ? recent : [
    railToLearnHead(list, toLearn.length),
    ...(isToLearnOpen() ? toLearn : []),
    ...(recent.length ? [railRecentHead(list), ...recent] : []),
  ];
  if (!next.length) {
    const empty = list.querySelector(".rail-empty") || document.createElement("div");
    empty.className = "rail-empty"; empty.textContent = "No documents yet."; next.push(empty);
  }
  reconcileChildren(list, next);
  if (firstHoleId) list.scrollTop = 0;
  applyRailState();
}

function isToLearnOpen() {
  return safeLocalStorageGet(TO_LEARN_CLOSED_KEY) !== "1";
}

function railToLearnHead(list, count) {
  let head = list.querySelector("button.rail-head");
  if (!head) {
    head = document.createElement("button"); head.className = "rail-head"; head.type = "button";
    head.innerHTML = `<span></span>${iconSvg("chevron")}`;
  }
  head.setAttribute("aria-expanded", String(isToLearnOpen()));
  head.querySelector("span").textContent = `${translateUiLabel ? translateUiLabel("To learn") : "To learn"} · ${count}`;
  return head;
}

function railRecentHead(list) {
  const head = list.querySelector("div.rail-head") || document.createElement("div");
  head.className = "rail-head";
  head.textContent = translateUiLabel ? translateUiLabel("Recent") : "Recent";
  return head;
}

function createRailIconButton(className, label, iconName) {
  const button = document.createElement("button");
  button.className = `rail-icon ${className}`; button.type = "button"; button.setAttribute("aria-label", label);
  button.innerHTML = iconSvg(iconName);
  return button;
}

function createRailRow(holeId) {
  const row = document.createElement("article"); row.className = "rail-row"; row.dataset.hole = holeId;
  const open = document.createElement("button"); open.className = "rail-open"; open.type = "button";
  const copy = document.createElement("span"); copy.className = "rail-row-copy";
  const title = document.createElement("span"); title.className = "rail-title"; copy.appendChild(title); open.appendChild(copy);
  const actions = document.createElement("span"); actions.className = "rail-actions";
  actions.append(createRailIconButton("rail-delete", "Delete", "delete"));
  row.append(open, actions);
  return row;
}

function patchRailRow(row, summary, formats) {
  const title = summary.title || "Untitled";
  row.classList.toggle("current", summary.hole_id === currentHoleId);
  const titleNode = row.querySelector(".rail-title");
  if (titleNode.textContent !== title) titleNode.textContent = title;
  const open = row.querySelector(".rail-open");
  open.draggable = !!currentHoleId && summary.hole_id !== currentHoleId;
  if (open.getAttribute("aria-label") !== title) open.setAttribute("aria-label", title);
  const updated = formatRelativeDate(summary.updated_at, formats);
  if (open.title !== updated) open.title = updated;
  const remove = row.querySelector(".rail-delete");
  const removeLabel = `Delete ${title}`;
  if (remove.getAttribute("aria-label") !== removeLabel) remove.setAttribute("aria-label", removeLabel);
}

function reconcileChildren(parent, next) {
  const retained = new Set(next);
  for (const child of Array.from(parent.children)) {
    if (!retained.has(child)) child.remove();
  }
  let cursor = parent.firstChild;
  for (const child of next) {
    if (child === cursor) {
      cursor = cursor.nextSibling;
    } else {
      parent.insertBefore(child, cursor);
    }
  }
}

const deleting = new Set();
async function deleteDocument(holeId) {
  if (!holeId || !canShare() || deleting.has(holeId)) return;
  deleting.add(holeId);
  try {
    await deleteWithUndo(holeId);
  } catch (error) {
    if (!currentHoleId) await showHome().catch(() => showBlankCanvas());
    showToast({ message: error?.message || "删除文档失败。" });
  } finally {
    deleting.delete(holeId);
  }
}

async function deleteWithUndo(holeId) {
  const origin = store;
  const deletingCurrent = holeId === editingId();
  if (deletingCurrent) {
    if (serverEditor()) {
      await serverModel.flushChanges();
      if (holeId !== editingId()) return;
    }
    await disposeCurrentHole();
    resetHoleSurface();
  }
  if (origin !== store || !canShare()) return;
  const hole = await origin.loadHole(holeId);
  if (!hole) throw new Error("这篇文档已不存在。");
  const assets = typeof origin.getAssets === "function"
    ? await origin.getAssets(holeId)
    : await Promise.all((await origin.listAssets(holeId)).map(async (name) => ({ name, blob: await origin.getAsset(holeId, name) })));
  if (assets.some(asset => !asset.blob)) throw new Error("附件备份不完整，未删除文档。");
  if (origin !== store || !canShare()) return;
  await origin.deleteHole(holeId, hole.updated_at);
  const projectBackup = hole.nodes.some(node => node.extensions?.local_project?.version === 1)
    ? import("./github/local-project.js").then(module => module.forgetProject(holeId)).catch(() => null) : null;
  if (safeLocalStorageGet(LAST_HOLE_KEY) === holeId) localStorage.removeItem(LAST_HOLE_KEY);
  // The backup must remain reachable even if the subsequent list refresh fails.
  showToast({
    message: `Deleted "${hole.title || "Untitled"}"`,
    actionLabel: "Undo",
    timeoutMs: 10000,
    onAction: async () => {
      if (origin !== store || !canShare()) return;
      try {
        await origin.saveHole(hole);
        const project = await projectBackup;
        if (project) {
          const { linkProject } = await import("./github/local-project.js");
          await linkProject(holeId, project.root, project.index).catch(() => showToast({ message: "请重新关联目录。" }));
        }
        if (typeof origin.putAssets === "function") await origin.putAssets(holeId, assets);
        else await Promise.all(assets.map((asset) => origin.putAsset(holeId, asset.name, asset.blob)));
      } catch (error) {
        showToast({ message: error?.message || "文档未能完整恢复。" });
      }
      await renderRail();
      if (!currentHoleId) void showHome();
    },
  });
  await renderRail().catch(() => {
    railSummaries = (railSummaries || []).filter(item => item.hole_id !== holeId);
    return renderRail({ refresh: false });
  });
  if (!deletingCurrent && !currentHoleId) void showHome(railSummaries);
  if (deletingCurrent && !currentHoleId && origin === store) {
    const next = railSummaries?.[0];
    if (next) {
      const nextHole = await store.loadHole(next.hole_id);
      if (nextHole) await startHole(nextHole, { replace: true });
    } else {
      await navigation.graph(true);
    }
  }
}

function toggleRail() {
  setRailOpen(!railOpen);
}

function syncRailPosition() {
  if (!railOpen) return;
  const rail = document.getElementById("web-rail");
  const toolbar = document.getElementById("tb-tools");
  if (!rail || !toolbar) return;
  rail.style.setProperty("--rail-top", `${toolbar.getBoundingClientRect().bottom + 14}px`);
}

function setRailOpen(value) {
  railOpen = !!value;
  if (railOpen) syncRailPosition();
  applyRailState();
  if (railOpen) document.getElementById("web-rail")?.focus({ preventScroll: true });
}

function applyRailState() {
  document.body.classList.toggle("rail-open", railOpen);
  const rail = document.getElementById("web-rail");
  const toggle = document.getElementById("t-rail");
  if (rail) rail.classList.toggle("open", railOpen);
  if (toggle) {
    toggle.setAttribute("aria-expanded", railOpen ? "true" : "false");
    toggle.classList.toggle("rail-on", railOpen);
  }
}

function refreshCurrentProvider(settings = loadSettings()) {
  if (!currentHost) return;
  currentHost.provider = providerForSettings(settings);
  currentHost.providerRequiredError = providerRequiredErrorForSettings(settings);
}

function providerForSettings(settings) {
  const runtime = loadedWorkspaceRuntime;
  if (!runtime) return null;
  if (serverSession && !isByokActive()) {
    // The admin key doubles as the proxy's bearer; the provider key stays on the server.
    if (!serverSession.unlocked || !serverSession.llmReady) return null;
    return runtime.createProvider(generationSettings(settings), serverSession.key);
  }
  const preset = providerFor(settings.preset);
  const key = getApiKey(settings);
  if (preset.requires_key && !key) return null;
  if (preset.requires_base_url && !runtime.isHttpUrl(settings.base_url)) return null;
  if (!String(settings.model || preset.model || "").trim()) return null;
  return runtime.createProvider(settings, key);
}

function providerRequiredErrorForSettings(settings) {
  if (serverSession && !isByokActive()) {
    return serverSession.unlocked
      ? { message: "Model calls are not configured on this server.", code: "llm_unconfigured" }
      : { message: "Unlock editing to ask.", code: "locked" };
  }
  return null;
}

function currentHoleNeedsPdfTranscription() {
  if (!currentHost) return false;
  for (const node of currentHost.state.nodes.values()) {
    if (node?.extensions?.pdf?.version === 2 && !node.extensions.pdf.converted) return true;
  }
  return false;
}

async function refreshPdfTranscriptionCapability(input = loadSettings()) {
  const settings = generationSettings(input);
  const runtime = await loadWorkspaceRuntime();
  const token = ++pdfTranscriptionCheckToken;
  currentPdfTranscriptionCapability = runtime.pdfTranscriptionCapability(settings);
  const { syncPdfTranscriptionControls } = await loadCanvasRuntime();
  syncPdfTranscriptionControls(document, currentPdfTranscriptionCapability);
  let detected = await runtime.detectPdfTranscriptionCapability(settings);
  if (token !== pdfTranscriptionCheckToken) return currentPdfTranscriptionCapability;
  if (detected.recommendedModel && (!serverSession || isByokActive()) && input === loadSettings()) {
    const next = { ...settings, transcribe_model: detected.recommendedModel };
    saveSettings({ ...next, api_key: getApiKey(settings) });
    refreshCurrentProvider(next);
    detected = await runtime.detectPdfTranscriptionCapability(next);
    if (token !== pdfTranscriptionCheckToken) return currentPdfTranscriptionCapability;
  }
  currentPdfTranscriptionCapability = detected;
  syncPdfTranscriptionControls(document, detected);
  return detected;
}

async function handleBranchAuthRequired({ node, error, retry }) {
  if (serverSession) {
    // The server refused the admin key: drop to the visitor view quietly.
    if (!isByokActive() && error?.status === 401 && !["llm_unconfigured", "locked"].includes(error?.code)) serverSession.dropInvalidKey();
    return;
  }
  const controller = await loadSettingsController();
  invalidateGenerationSetup();
  syncGenerationSetupUi();
  controller.open({
    trigger: document.getElementById("t-settings"),
    purpose: "recovery",
    status: error?.message || "Reconnect your model to continue.",
    focusKey: providerFor(loadSettings().preset).requires_key,
    onReady: () => retryBranch(node, retry),
  });
}

function mountModelSettings(host) {
  let active = true;
  let dispose = null;
  void loadSettingsController().then((controller) => {
    if (!active) return;
    dispose = controller.mountPane(host) || null;
  }).catch((error) => {
    if (active) host.textContent = error?.message || "Model settings are unavailable.";
  });
  return () => {
    active = false;
    dispose?.();
  };
}

function loadSettingsRuntime() {
  if (!settingsRuntimePromise) {
    settingsRuntimePromise = import("./settings/settings-runtime.js").then(({ createWebSettingsRuntime }) => {
      const runtime = createWebSettingsRuntime({
        server: !!serverSession,
        onSettingsChange: () => {
          refreshCurrentProvider();
          syncGenerationSetupUi();
          if (currentHoleNeedsPdfTranscription()) void refreshPdfTranscriptionCapability();
          else void loadWorkspaceRuntime().then((runtime) => {
            currentPdfTranscriptionCapability = runtime.pdfTranscriptionCapability(loadSettings());
          }).catch(() => {});
        },
      });
      settingsController = runtime.controller;
      return runtime;
    }).catch((error) => {
      settingsRuntimePromise = null;
      settingsController = null;
      throw error;
    });
  }
  return settingsRuntimePromise;
}

async function loadSettingsController() {
  return (await loadSettingsRuntime()).controller;
}


function warmSettingsRuntime() {
  if (settingsController || settingsRuntimePromise || settingsWarmScheduled) return;
  settingsWarmScheduled = true;
  const warm = () => {
    settingsWarmScheduled = false;
    void loadSettingsRuntime().catch(() => {});
  };
  if (typeof requestIdleCallback === "function") requestIdleCallback(warm, { timeout: 1200 });
  else setTimeout(warm, 0);
}

function loadWorkspaceRuntime() {
  if (!workspaceRuntimePromise) {
    workspaceRuntimePromise = import("./workspace-runtime.js").then((runtime) => {
      loadedWorkspaceRuntime = runtime;
      return runtime;
    }).catch((error) => {
      workspaceRuntimePromise = null;
      loadedWorkspaceRuntime = null;
      throw error;
    });
  }
  return workspaceRuntimePromise;
}

function warmWorkspaceRuntime() {
  if (loadedWorkspaceRuntime || workspaceRuntimePromise || workspaceWarmScheduled) return;
  workspaceWarmScheduled = true;
  const warm = () => {
    workspaceWarmScheduled = false;
    void loadWorkspaceRuntime().catch(() => {});
  };
  if (typeof requestIdleCallback === "function") requestIdleCallback(warm, { timeout: 1200 });
  else setTimeout(warm, 0);
}

function retryBranch(node, retry) {
  refreshCurrentProvider();
  retry?.();
  showToast({ message: `Retrying "${node?.title || "ask"}".` });
}

/** @param {{message?: string, actionLabel?: string, timeoutMs?: number, onAction?: Function | null}} [options] */
function showToast({ message, actionLabel = "", timeoutMs = 4000, onAction = null } = {}) {
  toastNotice?.show({ message, actionLabel, onAction, duration: timeoutMs });
}

function setIngestStatus(message, tone = "") {
  const el = document.getElementById("ingest-status");
  if (!el) return;
  el.textContent = message || "";
  el.className = `ingest-status${message ? " visible" : ""}${tone ? ` ${tone}` : ""}`;
  el.setAttribute("aria-live", tone === "error" ? "assertive" : "polite");
}

function setBlankZoom(value) {
  blankZoom = Math.min(2.5, Math.max(0.15, Number(value) || 1));
  const world = document.getElementById("world");
  if (world && !currentHoleId) world.style.transform = `translate(0px,0px) scale(${blankZoom})`;
  const label = document.getElementById("zoom-label");
  if (label && !currentHoleId) label.textContent = `${Math.round(blankZoom * 100)}%`;
}

function composerInputMaxHeight() {
  return composerPath === "paste" ? 360 : 240;
}

/* ---- server mode -------------------------------------------------------- */

/** A reader on the self-hosted site without the admin key. */
function canShare() { return !serverSession || (!!store && "canWrite" in store && store.canWrite()); }

function isVisitor() {
  return !!serverSession && !serverSession.unlocked;
}

/** True when server mode is explicitly switched to this browser's own BYOK model. */
function isByokActive() {
  return serverModel?.actions.getModelSource() === "byok";
}

function byokGenerationReady(settings = loadSettings()) {
  const preset = providerFor(settings.preset);
  const key = getApiKey(settings);
  if (preset.requires_key && !key) return false;
  if (preset.requires_base_url && !String(settings.base_url || "").trim()) return false;
  return !!String(settings.model || preset.model || "").trim();
}

function generationReady() {
  if (serverSession) {
    if (isByokActive()) return byokGenerationReady();
    return serverSession.unlocked && serverSession.llmReady;
  }
  return getGenerationSetupStatus().ready;
}

/** The provider settings generation uses: the server's proxy and models in server mode unless BYOK is active. */
function generationSettings(settings = loadSettings()) {
  if (!serverSession || isByokActive()) return settings;
  const status = serverSession.status;
  const model = String(status?.model || "");
  return {
    ...settings,
    preset: "custom_endpoint",
    base_url: serverRuntime.SERVER_LLM_BASE_URL,
    model,
    transcribe_model: String(status?.transcribe_model || model),
    reasoning: "",
  };
}

function applyInitialWebTheme() {
  try { applyTheme(); } catch {}
}

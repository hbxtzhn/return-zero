// Loaded only on a self-hosted page, together with the server controls.
import { normalizeViewState } from "../core/hole/bookmark.js";
import { installLockButton, installSearchButton } from "./server-ui.js";
import { BYOK_EPOCH, RemoteStore, clearByokCopies } from "./store/remote-store.js";
import { SETTINGS_KEY, loadSettings, patchSettings } from "./settings/settings.js";
import { clearAllApiKeys, forgetSessionKeys } from "./settings/credential-store.js";

export * from "./server-runtime.js";

const KEYS_CLEARED = "rh-web-keys-cleared";
const savedSource = () => loadSettings().model_source === "byok" ? "byok" : "site";
const message = (en, zh) => document.documentElement.lang === "en" ? en : zh;

export function createServerModel({ session, current, publish, mount, refresh, home, onSearch, showToast, capture }) {
  let lastConflict = 0;
  function onWriteError(error) {
    if (error.status === 401) {
      showToast({ message: message("Not saved. Unlock editing again.", "未保存，请重新解锁。"), timeoutMs: 10000 });
      return;
    }
    if (error.code === "conflict" || error.status === 409) {
      const now = Date.now();
      if (now - lastConflict < 8000) return;
      lastConflict = now;
      showToast({ message: error.message || "This document changed elsewhere. Reload to get the latest.", actionLabel: "Reload",
        timeoutMs: 15000, onAction: () => location.reload() });
    } else showToast({ message: error.code === "local_save" ? error.message : `Couldn't save to the server. ${error.message || ""}`.trim() });
  }
  function createStore(source) {
    return new RemoteStore({ session, capture, modelSource: source, onWriteError,
      onUnauthorized: () => session.dropInvalidKey() });
  }
  // /add shares the submitted article, independently of the model selection.
  let store = createStore(capture ? "site" : savedSource());
  publish(store);
  const getModelSource = () => capture ? savedSource() : store.modelSource;
  const sourceListeners = new Set();
  /** @param {() => void} listener */
  function subscribeSource(listener) {
    sourceListeners.add(listener);
    return () => { sourceListeners.delete(listener); };
  }
  let queue = Promise.resolve();
  /** @template T @param {() => T | Promise<T>} operation */
  function run(operation) {
    const next = queue.then(operation);
    queue = next.then(() => {}, () => {});
    return next;
  }
  /** @returns {Promise<{ok: true, source: 'site' | 'byok'} | {ok: false, source: 'site' | 'byok', message: string}>} */
  function action(operation) {
    return run(async () => {
      try {
        await operation();
        return { ok: true, source: getModelSource() };
      } catch (error) {
        return { ok: false, source: getModelSource(), message: error?.code === "draft" ? error.message :
          message("Couldn't finish the change. Check your edits and try again.", "更改未完成，请检查编辑内容后重试。") };
      }
    });
  }
  function report(result) {
    if (!result.ok) showToast({ message: result.message });
  }
  async function flush() {
    const { ui, host } = current();
    if ((/** @type {HTMLTextAreaElement | null} */ (document.querySelector("#composer-modal:not([hidden]) #composer-input")))?.value.trim() || document.querySelector("#ingest-status.busy,.body-editing,.note-editing,.note-draft,.nc-draft,#ask.visible.has-draft,.note-pop-actions.has-draft,.followup-composer.has-draft")) {
      throw Object.assign(new Error(message("Finish editing before switching models.", "请先完成编辑再切换模型。")), { code: "draft" });
    }
    if (host?.store?.documentId && store.canWrite()) return flushChanges();
    await ui?.flush();
    await host?.flushSave();
  }
  function abortRequests(host) {
    if (host) for (const request of host.abortByNode.values()) request.abort();
  }
  async function change(source, reason = "switch") {
    const { host, view } = current();
    const access = reason === "access";
    const clearing = reason === "clear";
    if (!access && !clearing && reason !== "invalidate" && source === getModelSource()) return;
    if (!access || store.owner !== "server" || session.unlocked) await flush();
    abortRequests(host);
    if (!access) await flush();
    const id = host?.store?.documentId || current().id;
    const previous = store;
    const next = createStore(source);
    const hole = id && await next.loadHole(id, { shared: clearing });
    if (id && !hole) throw new Error("Document unavailable");
    if (hole && view) {
      const position = normalizeViewState(view);
      const ids = new Set(hole.nodes.map(node => node.id));
      if (!ids.has(position.node_id)) position.node_id = hole.root_id;
      if (position.reader) position.reader.trail = position.reader.trail.filter(id => ids.has(id));
      for (const map of [position.cards, position.scrolls, position.pdf]) {
        for (const key of Object.keys(map || {})) if (!ids.has(map === position.pdf ? key.slice(0, key.lastIndexOf(":")) : key)) delete map[key];
      }
      hole.view_state = position;
    }
    if (clearing) {
      clearByokCopies();
      next.epoch = localStorage.getItem(BYOK_EPOCH);
    }
    const commit = target => {
      store = target;
      publish(store);
      return true;
    };
    try {
      if (hole) await mount(hole, { keepSettings: !access }, () => commit(next));
      else {
        commit(next);
        if (access) await home();
      }
      if (reason === "switch") patchSettings({ model_source: source });
    } catch (error) {
      // Only a source switch is reversible. Never restore erased answers or
      // resurrect an editor whose administrator access was revoked.
      if (reason === "switch" || reason === "storage") {
        next.retire();
        if (host && current().host !== host) {
          const restored = host.engine.toHole();
          restored.hole_id = id;
          restored.view_state = view;
          await mount(restored, { keepSettings: true }, () => commit(previous));
        } else commit(previous);
      }
      throw error;
    }
    previous.retire();
    if (previous.modelSource !== store.modelSource) {
      for (const listener of sourceListeners) {
        try { listener(); } catch {}
      }
    }
    refresh();
  }
  function clearCredentials(remote = false) {
    const { host, controller } = current();
    if (getModelSource() === "byok" && host) {
      host.provider = null;
      abortRequests(host);
    }
    if (remote) forgetSessionKeys();
    else {
      clearAllApiKeys();
      localStorage.setItem(KEYS_CLEARED, Math.random().toString(36));
    }
    controller?.clearSensitiveInputs();
    refresh();
  }
  const actions = {
    getModelSource,
    /** @param {"site" | "byok"} next */
    setModelSource: next => action(() => change(next)),
    clearCredentials: () => action(() => clearCredentials()),
    clearLocalAnswers: () => action(() => store.isLocalOnly() ? change("byok", "clear") : clearByokCopies()),
  };
  function blocked(error) {
    // Remote writes have already shown the error. Keep the mounted editor.
    if (error.name !== "RemoteStoreError" || !current().host?.saveChain.hasUnsaved()) throw error;
    return false;
  }
  async function flushChanges(teardown = false) {
    const { host, ui } = current();
    if (!host) return;
    // Stop the producer before the final snapshot, while a failed save can
    // still leave the same editor mounted. Never chase a live token stream.
    if (teardown) abortRequests(host);
    // The canvas stays interactive during a slow PUT. Drain any UI debounce
    // started while the previous snapshot was on its way to the server.
    do {
      await ui?.flush();
      if (!host.saveChain.hasUnsaved()) return;
      const content = host.engine.hasUnsavedContent();
      try { await host.flushSave(); }
      catch (error) {
        if (content || error.name !== "RemoteStoreError") throw error;
        // A failed bookmark alone cannot trap the reader on this page.
        if (!host.engine.hasUnsavedContent()) return;
        continue;
      }
      if (!teardown && host.abortByNode.size) return;
    } while (!host.disposed && store.canWrite());
  }

  let conflictNotice = null;
  let toast, close, openCopy;
  const pageTitle = document.title;
  function leave() {
    if (conflictNotice && !close.hidden) toast.hide();
    conflictNotice = null;
    document.title = pageTitle;
  }
  function conflict(id, title, moveAssets) {
    if (current().host?.store?.documentId !== id || !store.canWrite()) return;
    moveAssets(id);
    conflictNotice = { id, title };
    showConflict();
  }
  function showConflict() {
    const copy = conflictNotice;
    if (!copy) return;
    close.hidden = false;
    close.setAttribute("aria-label", message("Close", "关闭"));
    toast.show({
      message: message("This document changed elsewhere. Your edits are saved in a conflict copy.", "这篇文章在别处被改动。你的修改已保存在冲突副本中。"),
      actionLabel: message("Open copy", "打开副本"), duration: 0,
      onDismiss: () => { conflictNotice = null; },
      onAction: async () => {
        if (await flushChanges().catch(blocked) === false || copy !== conflictNotice) return;
        conflictNotice = null;
        document.title = copy.title;
        await openCopy(copy.id).catch(() => {});
      },
    });
  }
  function init(notice, adoptCopy) {
    toast = notice;
    openCopy = adoptCopy;
    close = document.querySelector("#web-toast [data-notice-dismiss]");
    window.addEventListener("beforeunload", event => {
      if (!store.canWrite()) return;
      const { host, ui } = current();
      if (!host?.store?.documentId) return;
      // Deliver UI debounces synchronously before checking the host queue.
      void ui?.flush().catch(() => {});
      const drafts = document.querySelectorAll(".body-editor, .note-editor");
      const changed = Array.from(drafts).some((/** @type {HTMLTextAreaElement} */ input) =>
        input.value !== (host.state.nodes.get(input.closest(".card")?.getAttribute("data-id"))?.markdown || ""));
      if (!changed && !host.engine.hasUnsavedContent()) return;
      event.preventDefault();
      event.returnValue = true;
    });
    document.body.classList.add("rh-server");
    let unlocked = session.unlocked;
    function applyClasses() {
      document.body.classList.toggle("rh-visitor", !unlocked);
      document.body.classList.toggle("rh-admin", unlocked);
    }
    applyClasses();
    installSearchButton({ onSearch });
    installLockButton({ session, onUnlocked: () => {}, onLock: () => action(async () => {
      await flush();
      session.lock();
    }).then(report) });
    let identity = session.key;
    session.subscribe(() => {
      const changed = identity !== session.key;
      identity = session.key;
      if (session.unlocked === unlocked) {
        if (changed && unlocked) refresh();
        return;
      }
      unlocked = session.unlocked;
      applyClasses();
      if (!unlocked && store.owner === "server") {
        store.retire();
        const { host } = current();
        if (host) {
          host.provider = null;
          abortRequests(host);
        }
      }
      void action(() => change(getModelSource(), "access")).then(report);
    });
    window.addEventListener("storage", ({ key }) => {
      // A pending key verdict must not race a queued document transition.
      if (key === KEYS_CLEARED) clearCredentials(true);
      if (key === BYOK_EPOCH) void action(() => store.isLocalOnly() && change("byok", "invalidate")).then(report);
      if (key === SETTINGS_KEY) void action(async () => {
        await change(savedSource(), "storage");
        refresh();
        current().controller?.syncProvider();
      }).then(report);
    });
    // An ordinary toast can temporarily take the slot, never dismiss the copy.
    return { show(options) {
      close.hidden = true;
      if (!conflictNotice) return toast.show(options);
      toast.show({ ...options, onExpire: showConflict,
        onAction: async () => { await options.onAction?.(); showConflict(); } });
    } };
  }
  return { actions, subscribeSource, run, init, flushChanges, blocked, leave, conflict, owns: hole => store.owns(hole) };
}

const PREFERENCE_SAVE_DEBOUNCE_MS = 400;

export function createHostPreferenceBacking(options) {
  options = options || {};
  const post = typeof options.post === "function" ? options.post : function () {};
  const documentTarget = options.documentTarget || (typeof document === "undefined" ? null : document);
  const windowTarget = options.windowTarget || (typeof window === "undefined" ? null : window);
  const debounceMs = Number.isFinite(options.debounceMs) ? options.debounceMs : PREFERENCE_SAVE_DEBOUNCE_MS;
  let pending = {};
  let timer = /** @type {ReturnType<typeof setTimeout> | 0} */ (0);
  let disposed = false;
  let posting = Promise.resolve();
  // Batches handed to post() whose broadcast has not come back yet, oldest first.
  const unacknowledged = [];

  function flush() {
    if (timer) {
      clearTimeout(timer);
      timer = 0;
    }
    const values = pending;
    pending = {};
    if (!Object.keys(values).length) return posting;
    const batch = { ...values };
    unacknowledged.push(batch);
    posting = posting.then(async function () {
      try {
        await post({ type: "preferences_patch", values: values });
      } catch (error) {
      } finally {
        unacknowledged.splice(unacknowledged.indexOf(batch), 1);
      }
    });
    return posting;
  }

  // The host broadcasts every patch back to its sender. An echo of an earlier
  // write must not overwrite an edit the reader has made since.
  function accepts(key, value) {
    const echoed = unacknowledged.findIndex(function (batch) {
      return Object.hasOwn(batch, key) && batch[key] === value;
    });
    for (let i = 0; i <= echoed; i++) delete unacknowledged[i][key];
    return (
      !Object.hasOwn(pending, key) &&
      !unacknowledged.some(function (batch) {
        return Object.hasOwn(batch, key);
      })
    );
  }

  function schedule() {
    if (timer) clearTimeout(timer);
    timer = setTimeout(flush, debounceMs);
  }

  function write(key, value) {
    if (disposed) return;
    pending[key] = value;
    schedule();
  }

  function onVisibilityChange() {
    if (documentTarget.hidden) flush();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (timer) clearTimeout(timer);
    timer = 0;
    documentTarget?.removeEventListener("visibilitychange", onVisibilityChange);
    windowTarget?.removeEventListener("pagehide", flush);
  }

  documentTarget?.addEventListener("visibilitychange", onVisibilityChange);
  windowTarget?.addEventListener("pagehide", flush);

  return {
    seed: options.seed && typeof options.seed === "object" ? options.seed : {},
    write: write,
    accepts: accepts,
    flush: flush,
    dispose: dispose,
  };
}

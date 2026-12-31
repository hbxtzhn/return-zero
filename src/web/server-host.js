/*
 * Server mode. When the page is served by the self-hosted server, the shell
 * carries <meta name="rh-host" content="server">: documents live on the server
 * (RemoteStore), model calls go through /api/llm, and an admin key held in
 * localStorage unlocks editing. Without the meta the app is the local,
 * IndexedDB + bring-your-own-key app, untouched.
 */

export const ADMIN_KEY_STORAGE = "rh-admin-key";
export const SERVER_LLM_BASE_URL = "/api/llm";

function readStoredKey() {
  try { return localStorage.getItem(ADMIN_KEY_STORAGE) || ""; } catch { return ""; }
}

/** @param {string} key */
function writeStoredKey(key) {
  try {
    if (key) localStorage.setItem(ADMIN_KEY_STORAGE, key);
    else localStorage.removeItem(ADMIN_KEY_STORAGE);
  } catch {}
}

/**
 * @typedef {{ mode: string, unlocked: boolean, local_only?: boolean, model: string, transcribe_model: string, llm_ready: boolean, usage?: { used: number, limit: number, resets_at: string } }} ServerStatus
 */

/** The admin session: one key, the server's last status, and listeners. */
/** @param {{ fetchImpl?: (input: string, init?: RequestInit) => Promise<Response> }} [options] */
export function createServerSession({ fetchImpl = (input, init) => fetch(input, init) } = {}) {
  let key = readStoredKey();
  let identityEpoch = 0;
  /** @type {ServerStatus | null} */
  let status = null;
  const listeners = new Set();

  function notify() {
    for (const listener of listeners) {
      try { listener(session); } catch {}
    }
  }

  const session = {
    get key() { return key; },
    get localOnly() { return status?.local_only === true; },
    get unlocked() { return (!!key || session.localOnly) && !!status?.unlocked; },
    get status() { return status; },
    get llmReady() { return !!status?.llm_ready && !!status?.model; },
    authHeaders() {
      /** @type {Record<string, string>} */
      const headers = {};
      if (key) headers.Authorization = `Bearer ${key}`;
      return headers;
    },
    /** Refreshes /api/status. A stored key the server no longer accepts is dropped quietly. */
    async refresh() {
      const epoch = identityEpoch;
      const requestKey = key;
      let response;
      try {
        response = await fetchImpl("/api/status", { headers: session.authHeaders(), cache: "no-store" });
      } catch {
        return status;
      }
      if (epoch !== identityEpoch || requestKey !== key) return status;
      if (!response.ok) return status;
      const next = await response.json().catch(() => null);
      if (!next || epoch !== identityEpoch || requestKey !== key) return status;
      status = next;
      if (key && (next.local_only || !next.unlocked)) {
        identityEpoch += 1;
        key = "";
        writeStoredKey("");
        if (!next.local_only) status = { ...next, unlocked: false };
      }
      notify();
      return status;
    },
    /**
     * @param {string} candidate
     * @returns {Promise<{ ok: boolean, message?: string }>}
     */
    async unlock(candidate) {
      const value = String(candidate || "").trim();
      const epoch = identityEpoch;
      if (!value) return { ok: false, message: "Enter the admin key." };
      let response;
      try {
        response = await fetchImpl("/api/unlock", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ key: value }),
          cache: "no-store",
        });
      } catch {
        return { ok: false, message: "Couldn't reach the server. Check your connection and try again." };
      }
      if (response.status === 204 || response.status === 200) {
        // Legacy installations use the original deployment key until the owner
        // picks a password. Never persist a chosen password as a bearer token.
        const token = response.status === 204 ? value : (await response.json().catch(() => null))?.token;
        if (!token || epoch !== identityEpoch) return { ok: false, message: "Unlock expired. Try again." };
        identityEpoch += 1;
        key = token;
        writeStoredKey(token);
        await session.refresh();
        return session.unlocked && identityEpoch === epoch + 1 ? { ok: true } : { ok: false, message: "Unlock expired. Try again." };
      }
      if (response.status === 429) {
        const wait = Number(response.headers.get("retry-after") || 0);
        const minutes = Math.max(1, Math.ceil(wait / 60));
        return { ok: false, message: `Too many wrong keys. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.` };
      }
      if (response.status === 401) return { ok: false, message: "That key is not valid." };
      return { ok: false, message: `The server answered ${response.status}. Try again.` };
    },
    /** @param {string} password */
    async changePassword(password) {
      const epoch = identityEpoch;
      if (!session.unlocked || session.localOnly) return false;
      const response = await fetchImpl("/api/admin/password", {
        method: "PUT", cache: "no-store", headers: { ...session.authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      const result = await response.json().catch(() => null);
      if (epoch !== identityEpoch) return false;
      if (response.status === 401) session.lock();
      if (!response.ok || !result?.token) return false;
      identityEpoch++;
      key = result.token;
      writeStoredKey(key);
      notify();
      return true;
    },
    lock(remote = false) {
      if (session.localOnly) return;
      identityEpoch += 1;
      key = "";
      if (!remote) writeStoredKey("");
      if (status) status = { ...status, unlocked: false };
      notify();
    },
    /** Called when the server rejects the stored key mid-session. */
    dropInvalidKey() {
      if (!key) return;
      session.lock();
    },
    /** @param {(session: any) => void} listener */
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  if (typeof window !== "undefined") window.addEventListener("storage", event => {
    if (event.key === null || (event.key === ADMIN_KEY_STORAGE && event.newValue !== key)) session.lock(true);
  });
  return session;
}

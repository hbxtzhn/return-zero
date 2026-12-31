import { maxAssetBytes, validateAssetName } from "../../core/assets.js";
import { normalizeViewState } from "../../core/hole/bookmark.js";
import { parsePersistedHole, toPersistedHole } from "../../core/schema.js";
import { assertSafeHoleId, assertSafeIngestId } from "../../core/store.js";
import { sameJson } from "./same-json.js";

export const CONFLICT_MESSAGE = "This document changed elsewhere. Reload to get the latest.";
const BASE_REVISION_HEADER = "X-Rabbithole-Base-Revision";
const VISITOR_VIEW_PREFIX = "rh-visitor-view:";
const BYOK_COPY_PREFIX = "rh-byok-copy:";
export const BYOK_EPOCH = "rh-byok-cleared";
const owners = new WeakMap();

function content(hole) {
  return { ...toPersistedHole(parsePersistedHole(hole)), updated_at: null, view_state: null };
}

function copyEpoch() {
  try { return localStorage.getItem(BYOK_EPOCH) || ""; } catch { return ""; }
}

export class RemoteStoreError extends Error {
  /** @param {string} message @param {{ status?: number, code?: string }} [details] */
  constructor(message, { status = 0, code = "" } = {}) {
    super(message);
    this.name = "RemoteStoreError";
    this.status = status;
    this.code = code;
  }
}

/**
 * The RabbitholeStore port over the server's HTTP API.
 *
 * Writes need the admin key. A visitor (no key) never sends one: whatever the
 * canvas would persist while reading — where they scrolled, a tidied layout,
 * a reaction — stays in this tab (the document in memory, the view in
 * localStorage). That makes "visitors never write" a property of the store,
 * not of every caller remembering to check.
 */
export class RemoteStore {
  /**
   * @param {{
   *   session: { key: string, unlocked: boolean, authHeaders: () => Record<string, string> },
   *   fetchImpl?: (input: any, init?: any) => Promise<Response>,
   *   modelSource?: 'site' | 'byok',
   *   capture?: boolean,
   *   onWriteError?: (error: RemoteStoreError) => void,
   *   onUnauthorized?: () => void,
   * }} options
   */
  constructor({ session, fetchImpl = (input, init) => fetch(input, init), modelSource = "site", capture = false, onWriteError = () => {}, onUnauthorized = () => {} }) {
    this.session = session;
    this.fetchImpl = fetchImpl;
    // A store belongs to one access period. Never promote an existing editor
    // when its tab unlocks or changes model source.
    this.modelSource = modelSource;
    this.owner = capture || session.unlocked ? "server" : modelSource === "byok" ? "byok-local" : "visitor-memory";
    this.epoch = copyEpoch();
    this.closed = false;
    this.onWriteError = onWriteError;
    this.onUnauthorized = onUnauthorized;
    /** The revision each document had when it was last loaded or saved here. @type {Map<string, string>} */
    this.revisions = new Map();
    /** Isolated from mutable canvas nodes and background reference reads. @type {Map<string, any>} */
    this.confirmed = new Map();
    /** Visitor-only, in-memory: documents as the canvas last left them. @type {Map<string, { revision: string, hole: any }>} */
    this.visitorCopies = new Map();
    /** @type {{ etag: string, holes: any[] } | null} */
    this.library = null;
  }

  canWrite() {
    return !this.closed && this.owner === "server" && this.session.unlocked;
  }

  /** Only visitors using their own model retain a private copy across refreshes. */
  isLocalOnly() {
    return this.owner === "byok-local";
  }

  owns(hole) {
    return !owners.has(hole) || owners.get(hole) === this;
  }

  /** @param {string} path @param {RequestInit} [init] */
  async request(path, init = {}) {
    const identity = this.session.key;
    const headers = { ...this.session.authHeaders(), ...(/** @type {Record<string, string>} */ (init.headers || {})) };
    let response;
    try {
      response = await this.fetchImpl(path, { cache: "no-store", ...init, headers });
    } catch (error) {
      throw new RemoteStoreError("Couldn't reach the server. Check your connection and try again.", { code: "network" });
    }
    if (response.ok || response.status === 304) return response;
    let message = `The server answered ${response.status}.`;
    let code = String(response.status);
    try {
      const body = await response.json();
      if (body?.error?.message) message = body.error.message;
      if (body?.error?.code) code = body.error.code;
    } catch {}
    const error = new RemoteStoreError(message, { status: response.status, code });
    if (response.status === 401 && identity && identity === this.session.key && !this.closed) this.onUnauthorized();
    throw error;
  }

  /** @param {string} path @param {RequestInit} init */
  async write(path, init) {
    return this.reportWrite(() => this.request(path, init));
  }

  /** @template T @param {() => Promise<T>} operation */
  async reportWrite(operation) {
    try {
      return await operation();
    } catch (error) {
      const failure = error instanceof RemoteStoreError ? error : new RemoteStoreError(String(error));
      this.onWriteError(failure);
      throw failure;
    }
  }

  async listHoles() {
    return (await this.request("/api/holes")).json();
  }

  /** Every document in one response, reused while the library is unchanged. */
  async loadLibrary() {
    const headers = this.library ? { "If-None-Match": this.library.etag } : {};
    const response = await this.request("/api/library", { headers });
    if (response.status === 304 && this.library) return this.library.holes;
    const body = await response.json();
    const holes = (Array.isArray(body?.holes) ? body.holes : []).map((hole) => parsePersistedHole(hole, { clone: false }));
    const etag = response.headers.get("etag") || "";
    this.library = etag ? { etag, holes } : null;
    return holes;
  }

  /** @param {string} holeId @param {{reference?: boolean, shared?: boolean}} [options] */
  async loadHole(holeId, {reference = false, shared = false} = {}) {
    const safeHoleId = assertSafeHoleId(holeId);
    let response;
    try {
      response = await this.request(`/api/holes/${encodeURIComponent(safeHoleId)}`);
    } catch (error) {
      if (error instanceof RemoteStoreError && error.status === 404) {
        if (!reference) {
          this.revisions.delete(safeHoleId);
          this.confirmed.delete(safeHoleId);
        }
        return null;
      }
      throw error;
    }
    const hole = parsePersistedHole(await response.json(), { clone: false });
    // A late background reference read must not change the write revision
    // of a document which has since become the foreground editor.
    if (reference) return hole;
    const revision = String(hole.updated_at ?? "");
    this.revisions.set(safeHoleId, revision);
    if (this.owner === "server") this.confirmed.set(safeHoleId, parsePersistedHole(hole));
    owners.set(hole, this);
    if (shared || this.owner === "server") return hole;
    if (this.isLocalOnly()) {
      const localCopy = readByokCopy(safeHoleId);
      if (localCopy && (localCopy.epoch || "") === this.epoch && this.epoch === copyEpoch() && localCopy.revision === revision && localCopy.hole) {
        const restored = parsePersistedHole(localCopy.hole);
        owners.set(restored, this);
        const view = readVisitorView(safeHoleId);
        if (view) restored.view_state = normalizeViewState(view);
        return restored;
      }
    }
    const copy = this.visitorCopies.get(safeHoleId);
    const visitorHole = copy && copy.revision === revision ? parsePersistedHole(copy.hole) : hole;
    owners.set(visitorHole, this);
    const view = readVisitorView(safeHoleId);
    if (view) visitorHole.view_state = normalizeViewState(view);
    return visitorHole;
  }

  /** @param {any} hole @param {{ updatedAt?: string }} [options] */
  async saveHole(hole, options = {}) {
    const holeId = assertSafeHoleId(hole?.hole_id);
    if (this.closed || !this.owns(hole)) return;
    owners.set(hole, this);
    const persisted = toPersistedHole(hole, { ...options, cloneExtensions: false });
    if (this.owner !== "server") {
      const revision = this.revisions.get(holeId) ?? "";
      if (!this.isLocalOnly()) this.visitorCopies.set(holeId, { revision, hole: persisted });
      else if (this.epoch === copyEpoch()) {
        try {
          localStorage.setItem(`${BYOK_COPY_PREFIX}${holeId}`, JSON.stringify({ revision, hole: persisted, epoch: this.epoch }));
        } catch {
          const error = new RemoteStoreError("Couldn't save this browser's local answers.", { code: "local_save" });
          this.onWriteError(error);
          throw error;
        }
      }
      return;
    }
    await this.reportWrite(() => this.putDocument(persisted, this.revisions.get(holeId) ?? ""));
  }

  /** @param {any} persisted @param {string} base */
  async putDocument(persisted, base) {
    this.assertWritable();
    const holeId = assertSafeHoleId(persisted.hole_id);
    const body = JSON.stringify(persisted);
    const response = await this.request(`/api/holes/${encodeURIComponent(holeId)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", [BASE_REVISION_HEADER]: base },
      body,
      keepalive: globalThis.document?.visibilityState === "hidden" && new TextEncoder().encode(body).length <= 65536,
    });
    const { updated_at: revision } = await response.json();
    if (!revision) throw new RemoteStoreError("Missing save revision.");
    this.revisions.set(holeId, String(revision));
    this.confirmed.set(holeId, { ...JSON.parse(body), updated_at: revision });
  }

  async copyAssets(id, dest) {
    for (const name of await this.listAssets(id)) {
      const blob = await this.getAsset(id, name);
      if (!blob) throw new RemoteStoreError("Missing conflict copy asset.");
      this.assertWritable();
      try {
        await this.request(`/api/holes/${encodeURIComponent(dest)}/assets/${encodeURIComponent(name)}`, { method: "PUT", body: blob });
      } catch (error) {
        // Uploads are create-only. A lost reply can leave the bytes in place.
        if (error.status !== 409) throw error;
        const stored = await this.getAsset(dest, name);
        if (!stored || stored.size !== blob.size) throw error;
        const bytes = new Uint8Array(await stored.arrayBuffer());
        if (!new Uint8Array(await blob.arrayBuffer()).every((byte, i) => byte === bytes[i])) throw error;
      }
    }
  }

  // Optimistic counterpart of the IndexedDB transaction. Only the last
  // failed attempt reaches the error toast.
  async commitEdit(holeId, reconcile, { discarded = null, keepView = false, deferRecovery = null, replay = null } = {}) {
    const id = assertSafeHoleId(holeId);
    if (this.closed) return null;
    return this.reportWrite(async () => {
      this.assertWritable();
      let latest = keepView || !this.confirmed.has(id) ? await this.loadHole(id) : this.confirmed.get(id);
      for (let round = 1; ; round++) {
        const base = String(latest?.updated_at ?? "");
        const next = reconcile(latest && toPersistedHole(parsePersistedHole(latest), { updatedAt: base }));
        if (!next) return null;
        const dest = assertSafeHoleId(next.hole_id);
        const sent = toPersistedHole(next);
        const finish = async () => {
          this.assertWritable();
          if (dest !== id) await this.copyAssets(id, dest);
          for (const name of discarded?.(sent) || []) {
            this.assertWritable();
            await this.request(`/api/holes/${encodeURIComponent(dest)}/assets/${encodeURIComponent(validateAssetName(name))}`, { method: "DELETE" });
          }
          return sent;
        };
        let written = false;
        try {
          await this.putDocument(sent, dest === id ? base : "");
          written = true;
          return await finish();
        } catch (error) {
          if (!written && error.status === 409) {
            if (round === 3) throw error;
            latest = await this.loadHole(id);
            continue;
          }
          // The reply may have disappeared after the server committed. Keep
          // recovery on this editor, never on a later mount of the same id.
          if (written || !error.status || error.status >= 500) {
            deferRecovery?.(() => this.reportWrite(async () => {
              if (this.closed) return null;
              const stored = await this.loadHole(dest);
              if (!stored) return null;
              // A later writer may already have changed unrelated fields.
              // Replaying our edit must be a no-op, not a new merge or copy.
              const actual = content(stored);
              const expected = dest === id && replay ? replay(content(sent), actual) : sent;
              if (!expected || !sameJson(content(expected), actual)) return null;
              return finish();
            }));
          }
          throw error;
        }
      }
    });
  }

  /** @param {string} holeId @param {any} viewState */
  async saveViewState(holeId, viewState) {
    const safeHoleId = assertSafeHoleId(holeId);
    if (this.closed) return;
    if (!this.canWrite()) {
      writeVisitorView(safeHoleId, normalizeViewState(viewState));
      return;
    }
    await this.write(`/api/holes/${encodeURIComponent(safeHoleId)}/view`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ view_state: normalizeViewState(viewState) }),
    });
  }

  /** @param {string} holeId @param {string} [backedUpRevision] */
  async deleteHole(holeId, backedUpRevision) {
    const safeHoleId = assertSafeHoleId(holeId);
    this.assertWritable();
    const revision = backedUpRevision ?? this.revisions.get(safeHoleId);
    await this.write(`/api/holes/${encodeURIComponent(safeHoleId)}`, {
      method: "DELETE", headers: revision ? { [BASE_REVISION_HEADER]: revision } : {},
    });
    this.revisions.delete(safeHoleId);
    this.confirmed.delete(safeHoleId);
  }

  /** @param {string} holeId */
  async listAssets(holeId) {
    const safeHoleId = assertSafeHoleId(holeId);
    return (await this.request(`/api/holes/${encodeURIComponent(safeHoleId)}/assets`)).json();
  }

  /** @param {string} holeId */
  async listAssetVersions(holeId) {
    const path = `/api/holes/${encodeURIComponent(assertSafeHoleId(holeId))}/assets`;
    const entries = await (await this.request(path + "?versions=1")).json();
    return entries.map(({ name, version, width, height }) => ({
      name, width, height,
      url: `${path}/${encodeURIComponent(validateAssetName(name))}?v=${encodeURIComponent(version)}`,
    }));
  }

  /** @param {string} holeId @param {string} name */
  async getAsset(holeId, name) {
    const safeHoleId = assertSafeHoleId(holeId);
    const safeName = validateAssetName(name);
    try {
      const response = await this.request(`/api/holes/${encodeURIComponent(safeHoleId)}/assets/${encodeURIComponent(safeName)}`);
      return await response.blob();
    } catch (error) {
      if (error instanceof RemoteStoreError && error.status === 404) return null;
      throw error;
    }
  }

  /** @param {string} holeId */
  async getAssets(holeId) {
    const names = await this.listAssets(holeId);
    return Promise.all(names.map(async (name) => ({ name, blob: await this.getAsset(holeId, name) })));
  }

  /** @param {string} holeId @param {string} name @param {Blob | ArrayBuffer | Uint8Array} bytes */
  async putAsset(holeId, name, bytes) {
    const safeHoleId = assertSafeHoleId(holeId);
    const safeName = validateAssetName(name);
    const blob = toBlob(bytes, safeName);
    if (!this.canWrite()) return;
    await this.write(`/api/holes/${encodeURIComponent(safeHoleId)}/assets/${encodeURIComponent(safeName)}`, { method: "PUT", body: blob });
  }

  /** @param {string} holeId @param {Array<{ name: string, blob?: any, bytes?: any }>} assets */
  async putAssets(holeId, assets) {
    for (const asset of assets) await this.putAsset(holeId, asset.name, asset.blob ?? asset.bytes);
  }

  /** @param {string} holeId @param {string} name */
  async deleteAsset(holeId, name) {
    const safeHoleId = assertSafeHoleId(holeId);
    const safeName = validateAssetName(name);
    if (!this.canWrite()) return;
    await this.write(`/api/holes/${encodeURIComponent(safeHoleId)}/assets/${encodeURIComponent(safeName)}`, { method: "DELETE" });
  }

  async createStaging() {
    this.assertWritable();
    return (await this.write("/api/staging", { method: "POST" })).json();
  }

  /** @param {string} ingestId @param {string} name @param {Blob | ArrayBuffer | Uint8Array} bytes */
  async putStagedAsset(ingestId, name, bytes) {
    const safeIngestId = assertSafeIngestId(ingestId);
    const safeName = validateAssetName(name);
    this.assertWritable();
    await this.write(`/api/staging/${encodeURIComponent(safeIngestId)}/${encodeURIComponent(safeName)}`, { method: "PUT", body: toBlob(bytes, safeName) });
  }

  /** @param {string} holeId @param {string} ingestId */
  async adoptStagedAssets(holeId, ingestId) {
    const safeHoleId = assertSafeHoleId(holeId);
    const safeIngestId = assertSafeIngestId(ingestId);
    this.assertWritable();
    return (await this.write(`/api/staging/${encodeURIComponent(safeIngestId)}/adopt`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ hole_id: safeHoleId }),
    })).json();
  }

  /** @param {string} ingestId */
  async discardStaging(ingestId) {
    const safeIngestId = assertSafeIngestId(ingestId);
    if (!this.canWrite()) return;
    await this.write(`/api/staging/${encodeURIComponent(safeIngestId)}`, { method: "DELETE" });
  }

  assertWritable() {
    if (!this.canWrite()) throw new RemoteStoreError("Unlock editing to import documents.", { status: 401, code: "locked" });
  }

  close() {}

  retire() {
    this.closed = true;
    this.confirmed.clear();
    this.visitorCopies.clear();
  }
}

/** @param {Blob | ArrayBuffer | Uint8Array} bytes @param {string} name */
function toBlob(bytes, name) {
  let blob;
  if (bytes instanceof Blob) blob = bytes;
  else if (bytes instanceof Uint8Array || bytes instanceof ArrayBuffer) blob = new Blob([/** @type {BlobPart} */ (bytes)]);
  else throw new Error("asset bytes must be a Blob, ArrayBuffer, or Uint8Array");
  const limit = maxAssetBytes(name);
  if (blob.size > limit) throw new Error(`asset bytes exceeds ${Math.round(limit / 1024 / 1024)} MB`);
  return blob;
}

/** @param {string} holeId */
function readVisitorView(holeId) {
  try {
    const raw = localStorage.getItem(`${VISITOR_VIEW_PREFIX}${holeId}`);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/** @param {string} holeId @param {any} viewState */
function writeVisitorView(holeId, viewState) {
  try { localStorage.setItem(`${VISITOR_VIEW_PREFIX}${holeId}`, JSON.stringify(viewState)); } catch {}
}

/** @param {string} holeId */
function readByokCopy(holeId) {
  try {
    const raw = localStorage.getItem(`${BYOK_COPY_PREFIX}${holeId}`);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/** Invalidate old editors in every tab before deleting their copies. */
export function clearByokCopies() {
  localStorage.setItem(BYOK_EPOCH, Math.random().toString(36));
  for (let i = localStorage.length - 1; i >= 0; i -= 1) {
    const key = localStorage.key(i);
    if (key?.startsWith(BYOK_COPY_PREFIX)) localStorage.removeItem(key);
  }
}

import fs from "node:fs/promises";
import path from "node:path";
import { assertSafeHoleId } from "../core/store.js";
import { FsStore, resolveAsset } from "../node/mcp/store/fs-store.js";
import { createAdminPassword } from "./admin-password.js";

/**
 * The server's storage interface: the RabbitholeStore port plus the small
 * server-owned state (the daily model-call counter). The filesystem
 * implementation reuses FsStore; an object-store implementation can replace
 * it later without touching the request handler.
 *
 * FsStore resolves its directory from RABBITHOLE_DIR on every call, so the
 * data directory is pinned there for the lifetime of the process.
 *
 * @param {{ dir: string }} options
 */
export function createFsStorage({ dir }) {
  const root = path.resolve(dir);
  process.env.RABBITHOLE_DIR = root;
  const store = new FsStore();
  const usagePath = path.join(root, "server", "usage.json");
  const agentTopicsPath = path.join(root, "server", "agent-topics.json");
  /** @param {string} holeId */
  const backupDir = (holeId) => path.join(root, "server", "agent-backups", assertSafeHoleId(holeId));
  const llmConfigPath = path.join(root, "llm-config.json");
  /** Atomic private configuration write. @param {string} file @param {any} record */
  async function writePrivate(file, record) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}.tmp`;
    const payload = JSON.stringify(record, null, 2);
    const handle = await fs.open(tmp, "wx", 0o600);
    try {
      try {
        await handle.writeFile(payload, "utf8");
        await handle.sync();
      } finally { await handle.close(); }
      await fs.rename(tmp, file);
    } catch (error) {
      await fs.unlink(tmp).catch(() => {});
      throw error;
    }
  }
  return {
    adminPassword: createAdminPassword(path.join(root, "server", "admin-password.json"), writePrivate),
    listHoles: () => store.listHoles(),
    loadHole: (holeId) => store.loadHole(holeId),
    saveHole: (hole, options) => store.saveHole(hole, options),
    saveViewState: (holeId, viewState) => store.saveViewState(holeId, viewState),
    deleteHole: (holeId) => store.deleteHole(holeId),
    listAssets: (holeId) => store.listAssets(holeId),
    listAssetVersions: (holeId) => store.listAssetVersions(holeId),
    readVersionedAsset: (holeId, name, unchanged) => store.readVersionedAsset(holeId, name, unchanged),
    getAsset: (holeId, name) => store.getAsset(holeId, name),
    putAsset: (holeId, name, bytes) => store.putAsset(holeId, name, bytes),
    deleteAsset: (holeId, name) => store.deleteAsset(holeId, name),
    createStaging: () => store.createStaging(),
    putStagedAsset: (ingestId, name, bytes) => store.putStagedAsset(ingestId, name, bytes),
    adoptStagedAssets: (holeId, ingestId) => store.adoptStagedAssets(holeId, ingestId),
    discardStaging: (ingestId) => store.discardStaging(ingestId),
    async readUsage() {
      try {
        return JSON.parse(await fs.readFile(usagePath, "utf8"));
      } catch {
        return null;
      }
    },
    /** @param {{ day: string, used: number }} usage */
    async writeUsage(usage) {
      await fs.mkdir(path.dirname(usagePath), { recursive: true });
      const tmp = `${usagePath}.${process.pid}.${Date.now()}.tmp`;
      await fs.writeFile(tmp, JSON.stringify(usage), "utf8");
      await fs.rename(tmp, usagePath);
    },
    /** Keeps a document as it is now, before an agent changes or deletes it. Named by its revision. @param {any} hole */
    async backupHole(hole) {
      const dir = backupDir(hole.hole_id);
      const assets = path.join(dir, "assets");
      await fs.mkdir(assets, { recursive: true });
      for (const name of await store.listAssets(hole.hole_id)) {
        const source = await resolveAsset(hole.hole_id, name);
        if (!source) continue;
        const kept = path.join(assets, name);
        // A stored file never changes under its name, so a hard link keeps it without a second copy.
        await fs.link(source, kept).catch(async (error) => {
          if (error?.code !== "EEXIST") await fs.copyFile(source, kept);
        });
      }
      await writePrivate(path.join(dir, `${Date.parse(hole.updated_at) || 0}.json`), hole);
    },
    /** Newest first. @param {string} holeId @returns {Promise<string[]>} */
    async listBackups(holeId) {
      const names = await fs.readdir(backupDir(holeId)).catch((error) => {
        if (error?.code === "ENOENT") return [];
        throw error;
      });
      return names.filter((name) => /^\d+\.json$/.test(name))
        .map((name) => Number.parseInt(name, 10))
        .sort((a, b) => b - a)
        .map((at) => new Date(at).toISOString());
    },
    /** @param {string} holeId @param {number} at */
    async loadBackup(holeId, at) {
      try {
        return JSON.parse(await fs.readFile(path.join(backupDir(holeId), `${at}.json`), "utf8"));
      } catch (error) {
        if (/** @type {any} */ (error)?.code === "ENOENT") return null;
        throw error;
      }
    },
    /** Puts back the files a document has lost since its backup. @param {string} holeId */
    async restoreBackupAssets(holeId) {
      const dir = path.join(backupDir(holeId), "assets");
      const live = new Set(await store.listAssets(holeId));
      for (const name of await fs.readdir(dir)) {
        if (!live.has(name)) await store.putAsset(holeId, name, await fs.readFile(path.join(dir, name)));
      }
    },
    /** Documents agents have created, kept after deletion so a retry cannot bring one back. @returns {Promise<string[]>} */
    async readAgentTopics() {
      try {
        return JSON.parse(await fs.readFile(agentTopicsPath, "utf8"));
      } catch (error) {
        if (/** @type {any} */ (error)?.code === "ENOENT") return [];
        throw error;
      }
    },
    /** @param {string[]} holeIds */
    writeAgentTopics: (holeIds) => writePrivate(agentTopicsPath, holeIds),
    async readLlmConfig() {
      try {
        return JSON.parse(await fs.readFile(llmConfigPath, "utf8"));
      } catch (error) {
        if (/** @type {any} */ (error)?.code === "ENOENT") return null;
        throw error;
      }
    },
    writeLlmConfig: record => writePrivate(llmConfigPath, record),
    async deleteLlmConfig() {
      try {
        await fs.unlink(llmConfigPath);
      } catch (error) {
        if (/** @type {any} */ (error)?.code === "ENOENT") return;
        throw error;
      }
    },
  };
}

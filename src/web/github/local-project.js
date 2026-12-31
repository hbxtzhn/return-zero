import { versionedAssetUrl } from "../../ui/versioned-asset-url.js";

// Directory permissions and the path index belong only to this browser origin.
// Never attach a handle, path index, or local directory name to a document.
const database = "return-zero-projects";
const previous = "sidelearn-projects";
let migration;

function openFolders(name, mode) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(name, 1);
    open.onupgradeneeded = () => {
      // Another tab may have finished migrating since we listed databases.
      if (name === previous) open.transaction.abort();
      else open.result.createObjectStore("folders");
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      try { resolve(db.transaction("folders", mode)); }
      catch (error) { reject(error); }
      finally { db.close(); }
    };
  });
}

async function migrateFolders() {
  if (indexedDB.databases && !(await indexedDB.databases()).some(db => db.name === previous)) return;
  const read = await openFolders(previous, "readonly");
  const source = read.objectStore("folders");
  const keys = source.getAllKeys(), values = source.getAll();
  await completed(read);
  const write = await openFolders(database, "readwrite");
  const target = write.objectStore("folders");
  keys.result.forEach((id, i) => {
    const check = target.getKey(id);
    check.onsuccess = () => {
      if (check.result === undefined) target.add(values.result[i], id);
    };
  });
  await completed(write);
  await new Promise((resolve, reject) => {
    const remove = indexedDB.deleteDatabase(previous);
    remove.onsuccess = remove.onblocked = () => resolve(undefined);
    remove.onerror = () => reject(remove.error);
  });
}

function completed(tx) {
  return new Promise((resolve, reject) => {
    tx.onabort = () => reject(tx.error || new Error("无法保存目录授权。"));
    tx.oncomplete = () => resolve(undefined);
  });
}

async function transact(id, mutate = null) {
  // On failure leave the original intact for the next page load.
  await (migration ||= migrateFolders().catch(() => {}));
  const tx = await openFolders(database, mutate ? "readwrite" : "readonly");
  const store = tx.objectStore("folders");
  const get = store.get(id);
  let value;
  get.onsuccess = () => {
    value = get.result;
    if (!mutate) return;
    const next = mutate(value);
    if (next === undefined) return;
    if (next === null) store.delete(id);
    else store.put(next, id);
  };
  await completed(tx);
  return value;
}

export function linkProject(id, root, index = []) {
  return transact(id, () => ({ root, index, version: crypto.randomUUID() }));
}

export const readProject = id => transact(id);
export const forgetProject = id => transact(id, () => null);

// Don't resurrect a disconnected directory if another tab was still searching.
export function refreshProject(id, version, index) {
  return transact(id, old => old?.version === version ? { ...old, index } : undefined);
}

export function searchProject(root, index, query, signal) {
  signal.throwIfAborted();
  const worker = new Worker(versionedAssetUrl("local-worker.js"), { type: "module" });
  let abort;
  return new Promise((resolve, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    worker.onerror = event => { event.preventDefault(); reject(new Error("无法启动本地目录搜索，请刷新页面重试。")); };
    worker.onmessageerror = () => reject(new Error("无法读取目录授权。"));
    worker.onmessage = ({ data }) => {
      if (data.error) reject(new DOMException("项目目录已移动或权限失效，请重新关联目录。", data.error));
      else resolve(data);
    };
    worker.postMessage({ root, index, query });
  }).finally(() => {
    signal.removeEventListener("abort", abort);
    worker.terminate();
  });
}

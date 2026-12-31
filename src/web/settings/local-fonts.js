// Vendor files stay in this browser. Never put them in the document store,
// its sync queue, the exported HTML, or a server request.
const loaded = new Map();

async function cache(key, files = undefined) {
  const db = await new Promise((resolve, reject) => {
    const open = indexedDB.open("rh-reading-fonts", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("files");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => resolve(open.result);
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("files", files === undefined ? "readonly" : "readwrite");
      const store = tx.objectStore("files");
      const request = files === undefined ? store.get(key) : files ? store.put(files, key) : store.delete(key);
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}

async function register(key, files) {
  const fonts = await Promise.all(files.map(async (file, i) => {
    const weight = key === "oppo" ? "100 700" : i ? "500" : "400";
    const font = new FontFace(`SL-import-${key}`, await file.arrayBuffer(), { weight });
    return font.load();
  }));
  return fonts;
}

function swap(key, fonts) {
  for (const old of loaded.get(key) || []) document.fonts.delete(old);
  loaded.set(key, fonts);
  for (const font of fonts) document.fonts.add(font);
}

const pending = new Map();
export function restoreFont(key) {
  if (loaded.has(key)) return Promise.resolve(loaded.get(key).length);
  if (!pending.has(key)) {
    pending.set(key, cache(key).then(async files => {
      if (files?.length) swap(key, await register(key, files));
      return files?.length || 0;
    }).finally(() => pending.delete(key)));
  }
  return pending.get(key);
}

export async function importFont(key, selection) {
  await pending.get(key)?.catch(() => {});
  const files = Array.from(selection);
  if (!files.length || files.length > 2 || files.some(file => !file.size || file.size > 32 * 1024 * 1024)) {
    throw new Error("请选择官方字体文件，每个文件最多 32 MB。");
  }
  if (key === "mi") {
    files.sort((a, b) => a.name.localeCompare(b.name));
    if (!/^MiSans-Light\.(ttf|otf|woff2?)$/i.test(files[0].name) || (files[1] && !/^MiSans-Medium\.(ttf|otf|woff2?)$/i.test(files[1].name))) {
      throw new Error("请选择 MiSans-Light 文件，可同时选择 MiSans-Medium 用于标题。");
    }
  } else if (files.length !== 1 || !/^oppo.*sans.*\.(ttf|otf|woff2?)$/i.test(files[0].name)) {
    throw new Error("请选择官方 OPPO Sans 4.0 中文可变字体文件。");
  }
  let fonts;
  try { fonts = await register(key, files); } catch { throw new Error("无法读取字体，请检查文件是否完整。"); }
  try {
    await cache(key, files);
    localStorage.setItem("rh-font-" + key, "1");
  } catch { throw new Error("浏览器无法保存字体，请检查本地存储空间或权限。"); }
  swap(key, fonts);
}

export async function removeFont(key) {
  await pending.get(key)?.catch(() => {});
  await cache(key, null);
  localStorage.removeItem("rh-font-" + key);
  swap(key, []);
}

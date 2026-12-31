import { assetUrl } from "./asset-url.js";

// Keep asset loading with the workspace, off the initial home-page path.
export async function createLiveAssetData(store, holeId, registerAssetName) {
  const data = {};
  const sizes = new Map();
  let disposed = false;
  function revoke(name) {
    if (!Object.hasOwn(data, name)) return;
    if (data[name].startsWith("blob:")) URL.revokeObjectURL(data[name]);
    sizes.delete(data[name]);
    delete data[name];
  }
  function dispose() {
    disposed = true;
    Object.keys(data).forEach(revoke);
  }
  try {
    if (typeof store.listAssetVersions === "function") {
      for (const { name, url, width, height } of await store.listAssetVersions(holeId)) {
        data[name] = url;
        if (width && height) sizes.set(url, { width, height });
      }
    } else {
      // One IndexedDB transaction returns Blob handles for the complete lease.
      const assets = typeof store.getAssets === "function"
        ? await store.getAssets(holeId)
        : await Promise.all((await store.listAssets(holeId)).map(async (name) => ({ name, blob: await store.getAsset(holeId, name) })));
      for (const { name, blob } of assets) {
        if (blob) data[name] = await assetUrl(name, blob);
      }
    }
  } catch (error) {
    dispose();
    throw error;
  }
  return {
    data, sizes, revoke, dispose,
    register(name, blob) {
      if (disposed) return;
      revoke(name);
      data[name] = URL.createObjectURL(blob);
      registerAssetName(name);
    },
  };
}

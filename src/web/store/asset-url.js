import { blobToDataUrl } from "../transport/direct-host-values.js";

/**
 * An address to show a stored file at. An SVG may come from another site, and
 * opened on its own from a blob: address its scripts would run as this site;
 * a data: address belongs to no site.
 * @param {string} name @param {Blob} blob @returns {Promise<string>}
 */
export async function assetUrl(name, blob) {
  if (!name.endsWith(".svg")) return URL.createObjectURL(blob);
  return blobToDataUrl(new Blob([blob], { type: "image/svg+xml" }));
}

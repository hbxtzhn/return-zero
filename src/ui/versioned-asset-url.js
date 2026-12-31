/** @param {string} name */
export function versionedAssetUrl(name) {
  const url = new URL(name, document.baseURI);
  // The shell replaces the body (including the app script) when it mounts.
  const styles = /** @type {HTMLLinkElement | null} */ (
    document.head.querySelector('link[rel="stylesheet"][href*="styles.css?v="]')
  );
  if (styles) url.search = new URL(styles.href).search;
  return url.href;
}

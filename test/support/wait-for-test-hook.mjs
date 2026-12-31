// Network idle and even the first rendered card can precede app startup's
// final hook installation. A test may also have injected a partial clock seam.
/** @param {import("playwright").Page} page @param {string} name */
export async function waitForTestHook(page, name) {
  await page.waitForFunction(hook => typeof window.__rabbitholeTest?.[hook] === "function", name);
}

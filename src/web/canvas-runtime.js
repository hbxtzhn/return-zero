// The document canvas is deliberately behind one dynamic boundary in the
// hosted app. The blank landing and project rail do not need the markdown,
// math, PDF, snapshot, or transport runtimes; loading this module warms all of
// them together before a Rabbithole is mounted.
import { nodes } from "../ui/core.js";
export { refreshFooters } from "./settings/footer.js";
export { createLearning } from "./learning.js";
export { createRelated, revealPassage } from "./related/panel.js";
export { startRabbithole } from "../ui/entry.js";
export { syncPdfTranscriptionControls } from "../ui/pdf-view.js";
export { buildSnapshotHtml, buildSnapshotProjection, setSnapshotHooks } from "../ui/snapshot.js";
export { flushPendingSaves } from "../ui/transport-status.js";
export { registerRendererAssetName } from "../ui/renderer.js";
export { captureViewState } from "../ui/view-state.js";
export { whenViewAnimationSettled } from "../ui/canvas/camera.js";
export { anchorClipBounds, viewportRect as overlayViewportRect } from "../ui/overlay/anchor.js";
export { disposePalette, initPalette, togglePalette } from "../ui/palette.js";

// A conflict copy keeps the live canvas, including open drafts. Its copied
// assets have new server versions; only a fresh mount has those cache keys.
export function moveAssets(lease, id) {
  if (!lease) return;
  const moved = new Map();
  for (const [name, url] of Object.entries(lease.data)) {
    if (!url.startsWith("/api/holes/")) continue;
    const next = `/api/holes/${encodeURIComponent(id)}/assets/${encodeURIComponent(name)}`;
    lease.data[name] = next;
    moved.set(url, next);
    if (lease.sizes.has(url)) lease.sizes.set(next, lease.sizes.get(url));
    lease.sizes.delete(url);
  }
  if (!moved.size) return;
  for (const img of document.images) {
    const next = moved.get(img.getAttribute("src"));
    if (next) img.src = next;
  }
  // A later reader surface must render from the new bindings too.
  for (const node of Object.values(nodes)) {
    node._htmlFor = null;
    node._stream = null;
  }
}

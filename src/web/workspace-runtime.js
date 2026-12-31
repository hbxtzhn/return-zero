import { localEditor } from "./store/local-editor.js";
export { createLiveAssetData } from "./store/live-assets.js";
export { createProvider } from "./provider/openai-compatible.js";
export { detectPdfTranscriptionCapability, pdfTranscriptionCapability } from "./provider/pdf-transcription.js";
export { isHttpUrl } from "./provider/model-endpoint.js";
export { DirectRabbitholeHost, createHoleFromMarkdown, createPendingHoleFromQuestion } from "./transport/direct-host.js";
export { createServerFetch, openUrlToStoredHole } from "./ingest/url.js";
export { describePdfImportFailure, ingestPdfToStoredHole } from "./ingest/pdf.js";
export {
  buildRabbitholeExport,
  downloadRabbitholeExport,
  importRabbitholeFile,
  importSnapshotFile,
  rabbitholeFilename,
} from "./portable.js";

export function canvasEditor(store, hole, { showToast, openHoleAt, renderRail, serverModel, moveAssets }) {
  if (serverModel && !store.canWrite()) return store;
  return localEditor(store, hole, (id, title) => {
    const en = document.documentElement.lang === "en";
    if (serverModel) serverModel.conflict(id, title, moveAssets);
    else showToast({ message: en ? "Another window changed this document. Your edits are saved in a conflict copy." : "另一窗口改动了这篇文章。你的修改已保存在冲突副本中。",
      actionLabel: en ? "Open copy" : "打开副本", timeoutMs: 15000, onAction: () => { void openHoleAt(id, hole.root_id); } });
    void renderRail().catch(() => {});
  });
}

export async function releaseCanvas(ui, host, assets, preflushed) {
  const errors = [];
  if (ui) {
    if (!preflushed) try { await ui.flush(); } catch (error) { errors.push(error); }
    try { await ui.dispose(); } catch (error) { errors.push(error); }
  }
  if (host) {
    if (!preflushed) try { await host.flushSave(); } catch (error) { errors.push(error); }
    try { await host.dispose(); } catch (error) { errors.push(error); }
  }
  try { assets?.dispose(); } catch (error) { errors.push(error); }
  // Once detached, cleanup errors must not prevent the next canvas mounting.
  if (preflushed && errors.length) {
    console.error("Failed to release the previous document", errors);
    return;
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length) throw new AggregateError(errors, "Failed to close the previous document");
}

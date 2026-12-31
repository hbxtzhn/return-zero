import { isNoteNode } from "../core/hole/ask.js";
import { relationsOf } from "../core/hole/relations.js";
import { tagsOfHole } from "../core/hole/tags.js";

/*
 * Whole-library reads for the views that span documents: the tag picker, the
 * knowledge graph, and cross-document search. Each document is loaded once
 * and kept until its summary's updated_at changes, so reopening any of those
 * views costs one summary listing plus whatever actually changed.
 */
// Prefer a short stretch of prose over a long code sample or table. The
// graph only needs plain text and never renders the full document tree.
function graphPreview(markdown) {
  const sample = String(markdown || "").slice(0, 1600).replace(/<!--[\s\S]*?(?:-->|$)/g, "")
    .replace(/^#{1,6}\s+.*$/gm, "").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1");
  const prose = sample.replace(/(```|~~~)[\s\S]*?(?:\1|$)/g, " ")
    .replace(/^\|.*$/gm, "").replace(/\$\$[\s\S]*?(?:\$\$|$)/g, " ").trim();
  return (prose || sample).replace(/[`*~]/g, "").replace(/\s+/g, " ").trim().slice(0, 200);
}

export function createLibrary(store) {
  /** @type {Map<string, { updated_at: string, hole: any }>} */
  const cache = new Map();
  const snapshots = new WeakMap();
  let indexed = [], index;
  // Index immutable snapshots once per store. A role or model-source switch creates a new store.
  async function searchIndex(holes) {
    if (!index || holes.length !== indexed.length || holes.some((hole, i) => hole !== indexed[i])) {
      indexed = holes.slice();
      const pending = import("./related/search.js").then(({ buildIndex }) =>
        buildIndex(holes, "", () => new Promise(resolve => setTimeout(resolve, 0)), snapshots));
      index = pending;
      pending.catch(() => { if (index === pending) index = null; });
    }
    return index;
  }

  async function localDocuments(summaries) {
    const live = new Set(summaries.map(s => s.hole_id));
    for (const id of cache.keys()) if (!live.has(id)) cache.delete(id);
    const missing = summaries.filter(s => !cache.has(s.hole_id) || cache.get(s.hole_id).updated_at !== s.updated_at);
    for (let i = 0; i < missing.length; i += 128) {
      const batch = missing.slice(i, i + 128);
      const ids = batch.map(s => s.hole_id);
      const rows = store.loadDocuments ? await store.loadDocuments(ids) : await Promise.all(ids.map(id => store.loadHole(id)));
      for (const [j, hole] of rows.entries()) {
        if (hole) cache.set(ids[j], { updated_at: hole.updated_at, hole });
        else cache.delete(ids[j]);
      }
    }
    return summaries.map(s => cache.get(s.hole_id)?.hole).filter(Boolean);
  }

  return {
    /** Every stored document, newest first, loaded (or reused from cache). */
    async holes() {
      // A store that can return the whole library in one response (the
      // server) does, so the graph and search never cost a request per document.
      if (typeof store.loadLibrary === "function") return store.loadLibrary();
      return localDocuments(await store.listHoles());
    },
    async searchIndex() {
      return searchIndex(await this.holes());
    },
    /** Every tag in use, most used first. */
    async tags() {
      const counts = new Map();
      for (const hole of await this.holes()) for (const tag of tagsOfHole(hole)) counts.set(tag, (counts.get(tag) || 0) + 1);
      return [...counts.keys()].sort((a, b) => counts.get(b) - counts.get(a) || a.localeCompare(b));
    },
    /** The graph's input: one entry per document. */
    async graphDocs() {
      return (await this.holes()).map((hole) => ({
        hole_id: hole.hole_id,
        title: hole.title || hole.nodes?.find((node) => node.id === hole.root_id)?.title || "Untitled",
        root_id: hole.root_id,
        tags: tagsOfHole(hole),
        cards: (hole.nodes || []).map((node) => ({
          id: node.id,
          parent_id: node.parent_id,
          title: node.title || "Untitled",
          preview: graphPreview(node.markdown),
          note: isNoteNode(node),
          links: relationsOf(node),
        })),
      }));
    },
    invalidate(holeId) {
      index = null;
      indexed = [];
      if (holeId) cache.delete(holeId);
      else cache.clear();
    },
  };
}

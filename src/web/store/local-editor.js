import { cloneJson, toPersistedHole } from "../../core/schema.js";
import { extractNodeAssetRefs } from "../../core/assets.js";
import { createWhimsicalHoleId } from "../hole-id.js";
import { sameJson as same } from "./same-json.js";

const byId = nodes => new Map(nodes.map(node => [node.id, node]));

// Compare the tab's changes against its own last submitted snapshot. The
// database may contain other changes this tab has never displayed.
function changedFields(before, next, stored, extension = false) {
  const result = { ...stored };
  for (const key of new Set([...Object.keys(before), ...Object.keys(next)])) {
    if (same(before[key], next[key]) || same(stored[key], next[key])) continue;
    if (!extension && key === "extensions") {
      result.extensions = changedFields(before.extensions, next.extensions, stored.extensions, true);
      if (!result.extensions) return null;
      continue;
    }
    // Acknowledging a card is local reading activity, never a content conflict.
    if (extension && key === "attention") {
      if (stored[key]?.seen_at >= next[key]?.seen_at) continue;
    } else if (!same(before[key], stored[key])) return null;
    if (Object.hasOwn(next, key)) result[key] = next[key];
    else delete result[key];
  }
  return result;
}

function merge(base, local, latest) {
  if (!latest || latest.root_id !== base.root_id) return null;
  const before = byId(base.nodes), edits = byId(local.nodes), current = byId(latest.nodes);
  const out = { ...latest, updated_at: local.updated_at, view_state: local.view_state };
  if (local.title !== base.title) {
    if (latest.title !== base.title && latest.title !== local.title) return null;
    out.title = local.title;
  }
  for (const [id, original] of before) {
    const next = edits.get(id), stored = current.get(id);
    if (same(original, next) || same(next, stored)) continue;
    if (!next) {
      if (!same(stored, original)) return null;
      current.delete(id);
      continue;
    }
    if (!stored) return null;
    const merged = changedFields(original, next, stored);
    if (!merged) return null;
    current.set(id, merged);
  }
  for (const [id, node] of edits) {
    if (before.has(id)) continue;
    if (current.has(id) && !same(current.get(id), node)) return null;
    current.set(id, node);
  }
  out.nodes = [...current.values()];
  if (out.nodes.some(node => node.parent_id && !current.has(node.parent_id))) return null;
  return out;
}

function withoutAttention(hole) {
  return hole.nodes.map(node => ({ ...node, extensions: { ...node.extensions, attention: undefined } }));
}

// One editor per mounted canvas. Background library reads cannot advance its
// baseline. IndexedDB serializes the read, merge and write in one transaction.
export function localEditor(store, hole, onConflict) {
  let base = cloneJson(toPersistedHole(hole)), id = hole.hole_id, suffix = "";
  const removed = new Set();
  let review = null;
  let recover = null;
  return {
    guardReview(copyId, note, unchanged) {
      review = { copyId, note, unchanged };
      return () => { review = null; };
    },
    get documentId() { return id; },
    getAsset: (_, name) => store.getAsset(id, name),
    listAssets: () => store.listAssets(id),
    putAsset: (_, name, blob) => store.putAsset(id, name, blob),
    // Called synchronously between staging a replacement and flushing its
    // snapshot. The transaction checks all merged references before deletion.
    retireAssets(names) {
      for (const name of names) removed.add(name);
    },
    deleteAsset: async (_, name) => {
      if (base.nodes.some(node => [...extractNodeAssetRefs(node)].includes(name))) removed.add(name);
      else await store.deleteAsset(id, name);
    },
    saveViewState: (_, view) => store.saveViewState(id, view),
    async saveHole(snapshot) {
      // Resolve an uncertain write against its own submission, not the newer
      // keystrokes in this snapshot or changes only the other writer saw.
      if (recover) await recover();
      const local = cloneJson(toPersistedHole({ ...snapshot, hole_id: id, title: snapshot.title + suffix }));
      const pending = [...removed];
      function accept(saved) {
        if (!saved) return;
        for (const name of pending) removed.delete(name);
        const copy = saved.hole_id !== id;
        id = saved.hole_id;
        if (copy) suffix = saved.title.slice(snapshot.title.length);
        base = { ...local, hole_id: id, title: snapshot.title + suffix };
        if (copy) onConflict(id, saved.title);
      }
      const saved = await store.commitEdit(id, latest => {
        if (review && local.nodes.some(n => n.id === review.copyId)) {
          const stored = latest?.nodes.find(n => n.id === review.note.id);
          if (!review.unchanged(stored, review.note)) throw new Error("stale");
        }
        const merged = merge(base, local, latest);
        if (merged) return merged;
        // A stale reader alone must never resurrect a deleted document.
        if (!latest && base.title === local.title && same(withoutAttention(base), withoutAttention(local))) return null;
        const label = globalThis.document?.documentElement.lang === "en" ? " (conflict copy)" : "（冲突副本）";
        return { ...local, hole_id: createWhimsicalHoleId(), title: snapshot.title + label };
      }, { replay: (sent, stored) => merge(base, sent, stored), deferRecovery(resume) {
        recover = async () => {
          const confirmed = await resume();
          recover = null;
          accept(confirmed);
        };
      }, discarded(edited) {
        if (!pending.length) return [];
        const refs = new Set(edited.nodes.flatMap(node => [...extractNodeAssetRefs(node)]));
        return pending.filter(name => !refs.has(name));
      } });
      accept(saved);
    },
  };
}

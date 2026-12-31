import { extractNodeAssetRefs } from "../core/assets.js";
import { isNoteNode } from "../core/hole/ask.js";
import { RELATIONS, relationsOf } from "../core/hole/relations.js";
import { randomId } from "../core/utils.js";
import { createWhimsicalHoleId } from "./hole-id.js";

// A single write on the new root is enough. The library projects the reverse
// link so the source does not need a second save or a matching revision.
export function branchDocument(source, id, title, includeChildren) {
  const children = new Map();
  const byId = new Map();
  for (const node of source.nodes) {
    byId.set(node.id, node);
    if (!children.has(node.parent_id)) children.set(node.parent_id, []);
    children.get(node.parent_id).push(node);
  }
  const start = byId.get(id);
  if (!start?.parent_id || !title.trim()) throw new Error("invalid_branch");
  const queue = [start];
  const ids = new Map([[id, randomId("root")]]);
  const nodes = [];
  for (const original of queue) {
    if (original.status === "pending" || original.extensions?.pdf?.converting) throw new Error("pending_branch");
    const root = original === start;
    const node = structuredClone(original);
    node.id = ids.get(original.id);
    node.parent_id = root ? null : ids.get(original.parent_id);
    node.position = { x: original.position.x - start.position.x, y: original.position.y - start.position.y };
    node.extensions ||= {};
    delete node.extensions.canvas;
    delete node.extensions.canvas_references;
    // Retrieval links are local to the old document and its original IDs.
    if (node.extensions.study?.references) delete node.extensions.study.references;
    if (node.view) delete node.view.pin;
    if (root) {
      node.title = title.trim();
      node.collapsed = false;
      node.read = true;
      // Original selection offsets belong to the old parent. Keep the original
      // question, selected text and attachments, without a dangling anchor.
      if (node.origin) {
        delete node.origin.anchor;
        delete node.origin.kind;
      }
      delete node.extensions.note;
      node.view = {};
      node.base_url ||= byId.get(original.parent_id)?.base_url || byId.get(source.root_id)?.base_url || null;
      if (node.base_url) node.base_url_source = "explicit";
      const link = { holeId: source.hole_id, nodeId: id, type: "分支来源" };
      node.extensions[RELATIONS] = [link, ...relationsOf(node).filter((r) => r.holeId !== source.hole_id || r.nodeId !== id)];
    }
    nodes.push(node);
    for (const child of children.get(original.id) || []) {
      if (ids.has(child.id) || (!includeChildren && !(root && isNoteNode(child)))) continue;
      ids.set(child.id, randomId("node"));
      queue.push(child);
    }
  }
  return { hole_id: createWhimsicalHoleId(), root_id: nodes[0].id, title: nodes[0].title,
    created_at: new Date().toISOString(), view_state: null, nodes };
}

export async function saveBranch(store, source, copy, canWrite) {
  const names = new Set();
  for (const node of copy.nodes) for (const name of extractNodeAssetRefs(node)) names.add(name);
  const assets = [];
  for (const name of names) {
    const blob = await store.getAsset(source.hole_id, name);
    if (!blob) throw new Error("missing_asset");
    assets.push({ name, blob });
  }
  if (!canWrite()) throw new Error("closed");
  await store.saveHole(copy);
  try {
    if (assets.length) await store.putAssets(copy.hole_id, assets);
  } catch (error) {
    // Only remove the new, incomplete copy. Never touch the source document.
    await store.deleteHole(copy.hole_id);
    throw error;
  }
}

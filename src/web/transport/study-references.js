import { isNoteNode } from "../../core/hole/ask.js";
import { originalWindow } from "./document-context.js";
import { historyText } from "./sibling-context.js";

// A change detector for a text window, not a copy of the retrieved material.
function stamp(text) {
  let value = 0;
  for (let i = 0; i < text.length; i++) value = (Math.imul(value, 31) + text.charCodeAt(i)) | 0;
  return value;
}

export function sentReferences(context, { original, history }) {
  const links = [];
  // Only link fully included excerpts. The final budget may omit or cut a
  // candidate. Never infer that the model cited or relied on a passage.
  for (const part of context.document_passages || []) {
    const label = part.page ? `PDF p. ${part.page}` : part.section || "Original document";
    if (!original.includes(`[${label}] ${part.text}`)) continue;
    links.push({ block: part.block, offset: part.offset, page: part.page, section: part.section, stamp: stamp(part.text) });
  }
  for (const hit of context.history_locations || []) {
    if (!hit.excerpt || !history.includes(hit.text.replace(/\r\n?/g, "\n"))) continue;
    links.push({ id: hit.id, offset: hit.offset, length: hit.excerpt.length, stamp: stamp(hit.excerpt) });
  }
  const missed = context.study_mode === "source" && context.document_passages?.length === 0;
  return links.length || missed ? { links, missed } : undefined;
}

export function resolveReference(state, link) {
  const target = state.nodes.get(link.id || state.root_id);
  if (!target || isNoteNode(target) || target.status !== "answered" || !Number.isSafeInteger(link.offset) || link.offset < 0) return;
  if (link.id) {
    if (!target.origin || !Number.isSafeInteger(link.length) || link.length < 1 || link.length > 360) return;
    const text = historyText(target, link.offset, link.length);
    if (stamp(text) !== link.stamp) return;
    // Pick a plain run of prose to survive Markdown formatting.
    const quote = text.split(/[\n`*_#<>\[\]]/).sort((a,b) => b.length - a.length)[0].trim().slice(0, 120);
    return { id: target.id, passage: quote };
  }
  const part = originalWindow(target, link.block, link.offset);
  if (!part || part.page !== link.page || part.section !== link.section || stamp(part.text) !== link.stamp) return;
  return { id: target.id, passage: part.text.slice(0, 140), page: part.page, section: part.section.split(" › ").at(-1) };
}

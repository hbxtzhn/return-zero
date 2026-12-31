/*
 * Document tags live on the root node's extensions bag (`extensions.tags`):
 * a plain array of strings, so they persist, export, and import through the
 * existing node_extensions_patch event without a schema change.
 */

export const TAGS_NAMESPACE = "tags";
export const MAX_TAGS = 24;
export const MAX_TAG_LENGTH = 32;

// Not started yet. Links saved from a phone used to carry the last two names.
const TO_LEARN_TAGS = new Set(["待学习", "to learn", "待读", "read later"]);

/** @param {unknown} tag */
export function isToLearnTag(tag) {
  return TO_LEARN_TAGS.has(normalizeTag(tag).toLowerCase());
}

/** @param {unknown} value */
export function normalizeTag(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_TAG_LENGTH).trim();
}

/** Trim, collapse inner whitespace, drop empties and duplicates; first spelling wins. @param {unknown} value @returns {string[]} */
export function normalizeTags(value, limit = MAX_TAGS) {
  if (!Array.isArray(value)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of value) {
    const tag = normalizeTag(raw);
    const key = tag.toLocaleLowerCase();
    if (!tag || seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
    if (out.length >= limit) break;
  }
  return out;
}

/** @param {{ extensions?: Record<string, unknown> } | null | undefined} root */
export function tagsOfRoot(root) {
  return normalizeTags(root?.extensions?.[TAGS_NAMESPACE]);
}

/** @param {{ root_id?: string, nodes?: any[] } | null | undefined} hole */
export function tagsOfHole(hole) {
  const nodes = Array.isArray(hole?.nodes) ? hole.nodes : [];
  return tagsOfRoot(nodes.find((node) => node?.id === hole?.root_id) || null);
}

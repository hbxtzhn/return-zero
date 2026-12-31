/*
 * Re-anchoring after a document's own text is edited. A branch remembers the
 * words it was asked about (origin.selected_text) and where they sat in the
 * parent's rendered text (character offsets). When that text changes, the
 * words are found again — the occurrence nearest the old place wins — and a
 * branch whose words are gone loses only its mark, never its card or edge.
 */

/**
 * @param {string} text  the parent's rendered plain text after the edit
 * @param {string} selected  the words the branch was asked about
 * @param {number} previousStart  the branch's old offset_start
 * @returns {{ offset_start: number, offset_end: number } | null}
 */
export function relocateSelection(text, selected, previousStart) {
  const source = String(text ?? "");
  const needle = String(selected ?? "").trim();
  if (!needle) return null;
  const old = Number.isFinite(previousStart) ? Math.max(0, previousStart) : 0;
  let best = null;
  for (let at = source.indexOf(needle); at !== -1; at = source.indexOf(needle, at + 1)) {
    if (!best || Math.abs(at - old) < Math.abs(best.offset_start - old)) best = { offset_start: at, offset_end: at + needle.length };
  }
  if (best) return best;
  // The selection may have crossed a line or block boundary that renders with
  // different whitespace than the browser reported: match on collapsed space.
  const pattern = needle.split(/\s+/).map(escapeRegExp).join("\\s+");
  if (!pattern) return null;
  const re = new RegExp(pattern, "g");
  let match;
  while ((match = re.exec(source))) {
    const at = match.index;
    if (!best || Math.abs(at - old) < Math.abs(best.offset_start - old)) best = { offset_start: at, offset_end: at + match[0].length };
    if (match[0].length === 0) re.lastIndex += 1;
  }
  return best;
}

/**
 * Re-anchor every offset-anchored child of one parent against its new text.
 * Block and PDF anchors are left alone: they do not address rendered text.
 * @param {string} text
 * @param {Iterable<{ id: string, origin?: any }>} children
 * @returns {Record<string, { offset_start: number, offset_end: number } | null>}
 */
export function reanchorChildren(text, children) {
  /** @type {Record<string, { offset_start: number, offset_end: number } | null>} */
  const out = {};
  for (const child of children) {
    const anchor = child?.origin?.anchor;
    if (!anchor || anchor.block || anchor.pdf || !Number.isFinite(anchor.offset_start)) continue;
    out[child.id] = relocateSelection(text, child.origin.selected_text, anchor.offset_start);
  }
  return out;
}

/** @param {string} value */
function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// A relation belongs to its source card. Reverse links and graph edges are
// projections of the library, so confirming a link needs only one save.
export const RELATIONS = "knowledge_links";
export const RELATION_TYPES = ["前置知识", "底层实现", "技术演进", "工程应用", "对比方案", "相同原理", "相关知识"];

/** @typedef {{number: number, passage: string, prefix?: string, suffix?: string, section?: string, page?: number}} Citation */
/** @typedef {{holeId: string, nodeId: string, type: string, quote?: string, passage?: string, citations?: Citation[]}} Relation */
/** @param {unknown} value */
export function relationLabel(value) {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ").slice(0, 24) : "";
}

/** @param {any} node @returns {Relation[]} */
export function relationsOf(node) {
  const raw = node?.extensions?.[RELATIONS];
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const links = [];
  for (const link of raw) {
    if (typeof link?.holeId !== "string" || typeof link.nodeId !== "string" || !link.holeId || !link.nodeId) continue;
    const key = JSON.stringify([link.holeId, link.nodeId]);
    const type = relationLabel(link.type);
    if (!type || seen.has(key)) continue;
    seen.add(key);
    const citations = Array.isArray(link.citations) ? /** @type {any[]} */ (link.citations).slice(0, 6)
      .filter(c => Number.isInteger(c?.number) && c.number > 0 && c.number <= 6 && typeof c.passage === "string")
      .map(c => ({ number: c.number, passage: c.passage.slice(0, 160),
        ...(Number.isSafeInteger(c.page) && c.page > 0 ? { page: c.page } : {}),
        section: typeof c.section === "string" ? c.section.slice(0, 100) : "",
        prefix: typeof c.prefix === "string" ? c.prefix.slice(-40) : "",
        suffix: typeof c.suffix === "string" ? c.suffix.slice(0, 40) : "" })) : [];
    links.push({ holeId: link.holeId, nodeId: link.nodeId, type,
      ...(citations.length ? { citations } : {}),
      ...(typeof link.quote === "string" && link.quote ? { quote: link.quote.slice(0, 160) } : {}),
      ...(typeof link.passage === "string" && link.passage ? { passage: link.passage.slice(0, 160) } : {}),
    });
  }
  return links;
}

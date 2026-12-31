import { createConceptIndex } from "./concepts.js";
import { normalizePdfExtension } from "../../core/pdf-shared.js";
import { isReactionNote } from "../../core/hole/ask.js";
import { relationsOf } from "../../core/hole/relations.js";
import { tagsOfRoot } from "../../core/hole/tags.js";
// Work on text only. Neither document markup nor model replies become HTML.
function plain(value) {
  return String(value || "").replace(/<!--[^]*?-->/g, " ").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*#{1,6}\s+/gm, "").replace(/[`*~]|(?<!\w)_|_(?!\w)/g, "").replace(/[ \t]+/g, " ").trim();
}
function fold(text) { return text.normalize("NFKC").toLowerCase(); }
const stop = new Set("the and from with this that for what how are you into use can to in of an or is on it as by at we be do 如何 什么 为什么 么是 这个 一个 以及 通过 可以 使用 实现 进行 介绍 其中 原理 这里 需要 相关 知识 哪些 方式 untitled".split(" "));

// Adjacent Han pairs keep Chinese queries searchable without a dictionary.
// Latin technology names are whole tokens (TCP must not match TCPdump).
export function terms(text) {
  const result = new Set();
  const normalized = text.normalize("NFKC");
  for (const raw of normalized.match(/[\p{Script=Han}]+|[\p{Script=Latin}\d]+(?:[._\-][\p{Script=Latin}\d]+)*(?:\+\+|#)?/gu) || []) {
    const word = raw.toLowerCase();
    if (/^\p{Script=Han}/u.test(word)) {
      for (let i = 1; i < word.length; i++) {
        const pair = word.slice(i - 1, i + 1);
        if (!stop.has(pair) && !/[的了是在和与或]/.test(pair)) result.add(pair);
      }
    } else {
      // Preserve exact identifiers as well as their components. No substring
      // matching: TCPdump is one word, while e.ctrlKey also exposes ctrlKey.
      const add = (part) => {
        const key = part.toLowerCase();
        if (key.length > 1 && !stop.has(key) && !/^\d+$/.test(key)) result.add(key);
      };
      add(raw);
      for (const part of raw.split(/[._-]/)) {
        add(part);
        for (const piece of part.split(/(?<=[a-z])(?=[A-Z])/)) add(piece);
      }
    }
  }
  return result;
}

function sourceKey(value) {
  try {
    const url = new URL(value);
    if (!/^https?:$/.test(url.protocol)) return "";
    if (url.hostname === "github.com") return url.pathname.split("/").filter(Boolean).length >= 2
      ? "github.com/" + url.pathname.split("/").slice(1, 3).join("/").toLowerCase().replace(/\.git$/, "") : "";
    url.hash = "";
    return url.href;
  } catch { return ""; }
}

function record(hole, node, concepts) {
  const title = node.title || hole.title || "未命名";
  const pdf = node.extensions?.pdf && normalizePdfExtension(node);
  const pages = pdf && !pdf.converted ? pdf.lines : null;
  const text = pages ? pages.map(line => node.markdown.slice(line.s, line.e)).join("\n") : plain(node.markdown);
  const tags = node.id === hole.root_id ? tagsOfRoot(node) : [];
  const heading = plain([title, node.origin?.question, node.origin?.selected_text, ...tags].filter(Boolean).join(" "));
  const body = terms(text);
  const head = terms(heading);
  return { holeId: hole.hole_id, nodeId: node.id, concepts, title, doc: hole.title || title, markdown: node.markdown || "", pages, text, head,
    words: new Set([...head, ...body]), links: relationsOf(node), source: sourceKey(node.base_url),
    titleLower: fold(title), origin: node.origin, bodyText: fold(text), heading: fold(heading), root: node.id === hole.root_id };
}

/** @typedef {ReturnType<typeof record>} RecordEntry */
/** @param {any[]} holes @param {string} currentId @param {() => Promise<void>} [yieldTask]
 * @param {WeakMap<object, any>} [snapshots] Only for immutable library snapshots. */
export async function buildIndex(holes, currentId, yieldTask, snapshots) {
  /** @type {RecordEntry[]} */
  const records = [];
  const frequency = new Map();
  const searchable = [];
  const { learn, aliases, neighborsOf } = createConceptIndex();
  let nextYield = performance.now() + 10;
  for (const hole of holes) {
    for (const node of hole.nodes || []) {
      if (node.status === "pending" || isReactionNote(node)) {
        if (!currentId) searchable.push({ ...record(hole, node, []), pending: node.status === "pending" });
        continue;
      }
      // Definitions in the active document are useful too, but the document
      // itself must never be recommended as another source.
      let memo = snapshots?.get(node);
      if (!memo) {
        memo = {};
        snapshots?.set(node, memo);
      }
      const concepts = learn(node.title || hole.title || "", node.markdown || "", memo);
      if (hole.hole_id !== currentId) {
        const entry = memo.entry ||= record(hole, node, concepts);
        records.push(entry);
        searchable.push(entry);
        for (const t of entry.words) frequency.set(t, (frequency.get(t) || 0) + 1);
      }
      if (yieldTask && performance.now() >= nextYield) {
        await yieldTask();
        nextYield = performance.now() + 10;
      }
    }
  }
  return { records, searchable, frequency, aliases, neighborsOf };
}

function reasonFor(entry, selected, selection, keywords, alias, sameSource) {
  if (alias) return `文中别名 · ${alias}`;
  if (sameSource) return "相同来源";
  if (selected) {
    const where = fold(entry.title).includes(selected) ? "标题" : "内容";
    return `${where}匹配 · ${selection.slice(0, 24)}`;
  }
  // Han pairs are useful for ranking, but may cross a word boundary. Never
  // present them to readers as independent concepts.
  const token = keywords.find((k) => /[a-z]/.test(k));
  return token ? `共同提及 · ${token}` : "上下文匹配";
}

function excerpt(text, lower, needles) {
  let pos = -1;
  for (const needle of needles) {
    pos = lower.indexOf(needle);
    if (pos >= 0) break;
  }
  const start = Math.max(0, pos - 28, text.lastIndexOf("\n", pos) + 1);
  return text.slice(start, start + 112).split("\n")[0].trim();
}

/** @param {Awaited<ReturnType<typeof buildIndex>>} index
 * @param {{holeId: string, node: any, docTitle?: string, selection?: string, context?: string, query?: string}} options */
export function relatedCards(index, { holeId, node, docTitle = "", selection = "", context = "", query = "" }) {
  const selected = fold(selection.trim()).slice(0, 160);
  const focus = terms(selected || node.title || "");
  const alias = index.aliases.get(selected);
  const neighbors = index.neighborsOf(selected || fold(node.title || ""), context);
  const contextTerms = [...terms(context ? context.slice(0, 1600) : plain(node.markdown).slice(0, 1200))].filter((t) => !focus.has(t));
  const topic = terms(`${docTitle} ${node.title || ""}`);
  const source = sourceKey(node.base_url);
  const links = new Map(relationsOf(node).map((link) => [JSON.stringify([link.holeId, link.nodeId]), link]));
  const search = fold(query.trim()).split(/\s+/).filter(Boolean);
  const manual = search.length > 0;
  const results = [];
  const weight = (term) => 1 + Math.log((index.records.length + 1) / ((index.frequency.get(term) || 0) + 1));
  for (const entry of index.records) {
    if (entry.holeId === holeId) continue;
    const outgoing = links.get(JSON.stringify([entry.holeId, entry.nodeId]));
    const incoming = entry.links.find((l) => l.holeId === holeId && l.nodeId === node.id);
    const link = outgoing || incoming;
    const matches = (t) => entry.words.has(t);
    const sameSource = entry.source && source === entry.source;
    const contains = (t) => entry.heading.includes(t) || entry.bodyText.includes(t);
    const exact = selected.length > 1 && focus.size && (focus.has(selected) ? matches(selected) : contains(selected));
    const aliasMatch = alias && (/^[\w.+#-]+$/.test(alias) ? matches(alias) : contains(alias));
    const bridge = !manual && !exact && !aliasMatch && [...entry.concepts].find(term => neighbors.has(term));
    const keys = [...focus].filter(matches);
    // A link made on another passage is always available from the card menu,
    // but shouldn't crowd out the results for this particular selection.
    const anchor = outgoing?.quote || incoming?.passage;
    const anchored = selected && anchor && fold(anchor).includes(selected);
    if (manual) {
      if (!search.every((t) => contains(t) || fold(entry.doc).includes(t) || fold(link?.type || "").includes(t))) continue;
    } else if (selected && !exact && !aliasMatch && !anchored && !bridge && (!focus.size || keys.length < Math.ceil(focus.size / 2))) continue;
    const overlap = contextTerms.filter(matches);
    if (!manual && !link && !exact && !aliasMatch && !bridge && !sameSource) {
      if (!keys.length && overlap.length < 3) continue;
      if (keys.length + overlap.length < 2 && !keys.some((k) => entry.head.has(k))) continue;
    }
    const keywords = [...keys, ...overlap].sort((a, b) => weight(b) - weight(a));
    const relevance = (t) => weight(t) * (entry.head.has(t) ? 1.7 : 1);
    let score = (exact ? 15 : aliasMatch ? 12 : bridge ? 5 : 0) + (sameSource ? 6 : 0);
    for (const t of keys) score += 3 * relevance(t);
    for (const t of overlap) score += relevance(t);
    for (const t of topic) if (matches(t)) score += weight(t) * 0.4;
    for (const t of search) if (fold(entry.title).includes(t)) score += 25;
    const reason = link ? (outgoing ? "已关联 · " : "来自对方 · ") + link.type
      : manual ? "搜索匹配" : bridge ? `概念线索 · ${bridge}` : reasonFor(entry, exact && selected, selection, keywords, aliasMatch && !exact && alias, sameSource);
    const needles = manual ? search : [outgoing?.passage, incoming?.quote, exact && selected, aliasMatch && alias, bridge, ...keywords].filter(Boolean).map(fold);
    const passage = excerpt(entry.text, entry.bodyText, needles);
    const page = entry.pages?.find(line => entry.markdown.slice(line.s, line.e).includes(passage))?.p;
    const shared = [...new Set([...keys, ...overlap])];
    const suggest = !!(link || sameSource || bridge || aliasMatch || shared.some(k => k.length >= 3 && entry.head.has(k) && focus.has(k)) ||
      (shared.length >= 3 && shared.some(k => entry.head.has(k)) && shared.some(k => focus.has(k))));
    results.push({ entry, score, reason, passage, page, link, suggest, incoming: !!incoming && !outgoing });
  }
  results.sort((a, b) => Number(!!b.link) - Number(!!a.link) || b.score - a.score || a.entry.nodeId.localeCompare(b.entry.nodeId));
  // Keep all matches searchable, but give different documents and passages
  // first choice of the three preview slots. Never demote a confirmed link.
  const seenDocs = new Set(), seenTexts = new Set();
  const first = [], rest = [];
  for (const hit of results) {
    const signature = fold(hit.passage || hit.entry.title);
    if (!hit.link && !manual && (seenDocs.has(hit.entry.holeId) || seenTexts.has(signature))) rest.push(hit);
    else first.push(hit);
    seenDocs.add(hit.entry.holeId);
    seenTexts.add(signature);
  }
  return [...first, ...rest];
}

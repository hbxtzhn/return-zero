import { marked } from "marked";
import { terms } from "./search.js";

// Keep headings as context, not evidence. The lexer preserves code, list
// items and links without rendering a second copy of each document.
function inline(tokens) {
  return tokens.map(t => t.type === "image" || t.type === "html" ? "" : t.type === "br" ? " "
    : t.tokens ? inline(t.tokens) : t.text || "").join("");
}

export function blocks(markdown, { source = false } = {}) {
  const result = [];
  const headings = [];
  function add(value, code = false) {
    const text = source && code ? value.trim() : value.replace(/\s+/g, " ").trim();
    if (!text || /^Source: /i.test(text) || /^.+\.(?:[a-z]+):\d+(?:–\d+)?$/i.test(text)) return;
    const path = headings.filter(Boolean);
    result.push({ text, section: source ? headings.slice(1).filter(Boolean).join(" › ") || path[0] || "" : path.at(-1) || "" });
  }
  function walk(tokens) {
    for (const t of tokens) {
      if (t.type === "heading") {
        headings.length = t.depth;
        headings[t.depth - 1] = inline(t.tokens);
      } else if (t.type === "list") {
        for (const item of t.items) walk(item.tokens);
      } else if (t.type === "blockquote") walk(t.tokens);
      else if (t.type === "table") {
        for (const row of [t.header, ...t.rows]) add(row.map(cell => inline(cell.tokens)).join(" "));
      } else if (t.type === "code") add(t.text, true);
      else if (t.tokens) add(inline(t.tokens));
      else if (t.type === "text") add(t.text);
    }
  }
  walk(marked.lexer(markdown));
  return result;
}

// A printed line is useful for locating a quote, but a model needs the
// surrounding sentences. Build overlapping windows within one page only.
export function pdfBlocks(entry) {
  const pages = [];
  for (const line of entry.pages) {
    const text = entry.markdown.slice(line.s, line.e).replace(/\s+/g, " ").trim();
    if (!text) continue;
    if (pages.at(-1)?.page !== line.p) pages.push({ page: line.p, section: `p. ${line.p}`, text: "" });
    const part = pages.at(-1);
    part.text += (part.text ? " " : "") + text;
  }
  return pages;
}

function pdfWindow(text, start, sample, matches) {
  // Center context on the strongest sentence, with more space after the
  // match. Keep the quote inside the exact excerpt sent to the provider.
  let offset = 0, best = -1;
  for (const m of sample.matchAll(/\S[^.!?。！？]*(?:[.!?。！？]+|$)/gu)) {
    const words = terms(m[0]);
    const found = matches.filter(([term]) => words.has(term));
    const score = found.reduce((sum, [, weight]) => sum + weight, 0);
    if (score <= best) continue;
    best = score;
    const at = m[0].toLowerCase().indexOf(found[0]?.[0] || "");
    offset = m.index + Math.max(0, at);
  }
  const focus = start + offset;
  let from = Math.max(0, focus - 240);
  const boundary = text.slice(from, focus).match(/[.!?。！？]\s+/);
  if (from && boundary) from += boundary.index + boundary[0].length;
  else if (from) from += Math.max(0, text.slice(from, focus).indexOf(" ") + 1);
  let passage = text.slice(from, from + 900);
  const end = [...passage.matchAll(/[.!?。！？](?=\s|$)/g)].at(-1)?.index;
  if (end >= 450 && from + 900 < text.length) passage = passage.slice(0, end + 1);
  const quoteStart = Math.max(0, focus - from - 50);
  return { passage, quote: passage.slice(quoteStart, quoteStart + 160).trim(), from };
}

// Overlap long blocks so terms on either side of a boundary stay together.
// Rank the exact window that will be sent, never its omitted tail.
function candidates(entry, weights) {
  const parts = entry.pages ? pdfBlocks(entry) : blocks(entry.markdown);
  const hits = [];
  const title = entry.root ? entry.doc : `${entry.doc} › ${entry.title}`;
  for (const [i, { text, section }] of parts.entries()) {
    const label = section && section !== entry.title ? `${title} › ${section}` : title;
    const context = terms(section);
    const heading = [...weights].reduce((s, [t, w]) => s + (entry.head.has(t) || context.has(t) ? w : 0), 0);
    for (let start = 0; start < text.length; start += 760) {
      const sample = text.slice(start, start + 900).trim();
      const words = terms(sample);
      let matches = [...weights].filter(([term]) => words.has(term));
      if (matches.length || (heading && !start && (!i || parts[i - 1].section !== section))) {
        const begin = text.indexOf(sample, start);
        const pdf = parts[i].page && pdfWindow(text, begin, sample, matches);
        const passage = pdf ? pdf.passage : sample;
        if (pdf) {
          const sent = terms(passage);
          matches = [...weights].filter(([term]) => sent.has(term));
        }
        const quote = pdf ? pdf.quote : passage.slice(0, 160);
        const at = (pdf ? pdf.from : begin) + passage.indexOf(quote);
        const end = at + quote.length;
        const anchor = { section: section.slice(0, 100), ...(parts[i].page ? { page: parts[i].page, passage: quote } : {}),
          prefix: at ? text.slice(Math.max(0, at - 40), at) : (parts[i - 1]?.text || "").slice(-40),
          suffix: text.slice(end, end + 40) || (parts[i + 1]?.text || "").slice(0, 40) };
        hits.push({ matches, heading, passage, anchor, title: label.slice(0, 150), holeId: entry.holeId, nodeId: entry.nodeId });
      }
      if (start + 900 >= text.length) break;
    }
  }
  return hits.some(hit => hit.matches.length) ? hits.filter(hit => hit.matches.length) : hits.slice(0, 1);
}

export function passages(index, question, records = index.records) {
  const weights = new Map();
  for (const term of [...terms(question)].slice(0, 40)) {
    const alias = index.aliases.get(term);
    const weight = 1 + Math.log((index.records.length + 1) / (1 + (index.frequency.get(term) || 0)));
    weights.set(term, weight);
    if (alias && !weights.has(alias)) weights.set(alias, weight * 0.8);
  }
  const hits = [];
  // A focused search still uses document frequencies from the whole index.
  for (const entry of records) {
    if (![...weights.keys()].some(t => entry.words.has(t))) continue;
    for (const hit of candidates(entry, weights)) hits.push(hit);
  }
  const selected = [], seen = new Set(), covered = new Map();
  while (selected.length < 6) {
    let best, top = 0;
    for (const hit of hits) {
      if (seen.has(hit.passage)) continue;
      const previous = covered.get(hit.holeId);
      const gain = hit.matches.reduce((s, [t, w]) => s + (previous?.has(t) ? 0 : w), 0);
      if (previous && !gain) continue;
      // Reward new evidence within each document. A document's first
      // passage gets a small advantage over additional matches elsewhere.
      const score = (gain + Math.min(hit.heading, 4) * 0.15) * (previous ? 1 : 1.5);
      if (score > top) { best = hit; top = score; }
    }
    if (!best) break;
    const { matches, heading, ...source } = best;
    seen.add(source.passage);
    selected.push(source);
    const words = covered.get(source.holeId) || new Set();
    for (const [term] of matches) words.add(term);
    covered.set(source.holeId, words);
  }
  return selected;
}

import { isNoteNode } from "../../core/hole/ask.js";
import { studyIndex } from "../provider/exploration.js";
import { createConceptIndex } from "../related/concepts.js";
import { terms } from "../related/search.js";

// Index the live cards lazily. A changed card is re-indexed on the next ask,
// and a removed card cannot be returned or kept alive by its index entry.
const cards = new WeakMap();
const generic = new Set("怎么 项目 功能 具体 解释 讲解 代码 区别 关系 调用 下一 接下 下来 函数 讲过 之前 问题 作用 区别 情况 这个 那个 可以 继续 为什么 explain does about project code function called implementation when where which would should please example more could have done using".split(" "));

function indexCard(card) {
  const heading = `${card.title || ""} ${card.origin.selected_text || ""} ${card.origin.question || ""}`.slice(0, 700);
  const cached = cards.get(card);
  const raw = card.extensions?.study?.index;
  if (cached?.heading === heading && cached.markdown === card.markdown && cached.raw === raw) return cached;
  const text = (card.markdown || "").slice(0, 24000).replace(/<!--[^]*?-->|!\[[^\]]*\]\([^)]*\)|data:image\/\S+/gi, " ");
  const info = studyIndex(raw, text);
  const summary = info?.summary || text.split(/[。！？\n]|\.\s/, 1)[0].trim().slice(0, 120);
  const coverage = info?.coverage?.length ? info.coverage : [
    /比如|例如|举例|for example/i.test(text) && "example",
    /推导|derive|derivation/i.test(text) && "derivation",
    /```/.test(text) && "code",
    /直觉|类比|想象|intuition|analogy/i.test(text) && "intuition",
    /相比|区别|对比|versus/i.test(text) && "comparison",
  ].filter(Boolean);
  const concepts = info?.concepts?.join(" ") || "";
  const entry = { heading, markdown: card.markdown, raw, head: terms(heading), body: terms(text), text,
    key: terms(`${concepts} ${summary}`), summary, coverage, memo: {} };
  cards.set(card, entry);
  return entry;
}

function passage(text, keys) {
  const lower = text.toLowerCase();
  const offsets = keys.map(key => lower.indexOf(key)).filter(i => i >= 0);
  const start = offsets.length ? Math.max(0, Math.min(...offsets) - 90) : 0;
  return text.slice(start, start + 360).trim();
}

// Prefer nearby siblings, but also recover a specific explanation elsewhere
// on this canvas. Ancestors already have a separate, selection-aware window.
export function siblingContext(nodes, node, locations = []) {
  if (!node.parent_id) return "";
  const selected = String(node.origin?.selected_text || "").slice(0, 600);
  const wanted = [...terms(`${selected} ${String(node.origin?.question || "").slice(0, 600)}`)]
    .filter(key => !generic.has(key)).slice(0, 40);
  if (!wanted.length) return "";
  const lineage = new Set([node.id]);
  for (let id = node.parent_id; id && !lineage.has(id); id = nodes.get(id)?.parent_id) lineage.add(id);
  const hits = [];
  const aliases = createConceptIndex();
  const candidates = [];
  for (const other of nodes.values()) {
    const sibling = other.parent_id === node.parent_id;
    if (lineage.has(other.id) || other.status !== "answered" || !other.origin || isNoteNode(other)
      || other.source || other.extensions?.github?.path || (!sibling && !nodes.has(other.parent_id))) continue;
    const card = indexCard(other);
    aliases.learn(card.heading, card.text, card.memo);
    candidates.push({ card, other, sibling });
  }
  for (const word of [...wanted, selected.trim().toLowerCase()]) {
    const alias = aliases.aliases.get(word);
    if (alias) for (const key of terms(alias)) if (!wanted.includes(key)) wanted.push(key);
  }
  for (const { card, other, sibling } of candidates) {
    const { head, body, text, key: focus, summary, coverage } = card;
    const matches = wanted.filter(key => head.has(key) || body.has(key));
    if (!matches.length) continue;
    const exact = matches.some(key => /^[a-z][\w.-]{3,}$/i.test(key) || key === selected.trim().toLowerCase());
    if (!exact && matches.length < 2) continue;
    const score = matches.reduce((sum, key) => sum + (head.has(key) ? 3 : 1) + (focus.has(key) ? 2 : 0), sibling ? 1 : 0);
    const excerpt = passage(text, matches);
    const lead = summary && !excerpt.includes(summary) && matches.some(key => focus.has(key)) ? `${summary} … ` : "";
    const tags = coverage.length ? ` [${coverage.join(", ")}]` : "";
    hits.push({ score, id: other.id, excerpt, offset: text.indexOf(excerpt), text: `${(other.title || "").slice(0, 100)}${tags} — ${lead}${excerpt}` });
  }
  const selectedHits = new Set();
  for (const hit of hits.sort((a, b) => b.score - a.score)) {
    if (selectedHits.has(hit.text)) continue;
    selectedHits.add(hit.text);
    locations.push(hit);
    if (selectedHits.size === 2) break;
  }
  return [...selectedHits].join("\n");
}

export function historyText(card, offset, length) {
  return indexCard(card).text.slice(offset, offset + length);
}

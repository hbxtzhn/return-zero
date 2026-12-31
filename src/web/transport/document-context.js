import { normalizePdfExtension } from "../../core/pdf-shared.js";
import { blocks, pdfBlocks } from "../related/passages.js";
import { terms } from "../related/search.js";

// The index belongs to a live root, never the library or the saved document.
const indexes = new WeakMap();
function indexFor(root) {
  const { markdown } = root;
  const source = root.source || root.extensions?.pdf;
  const cached = indexes.get(root);
  if (cached?.markdown === markdown && cached.source === source) return cached;
  const pdf = source && normalizePdfExtension(root);
  const parts = source && !source.converted
    ? pdf ? pdfBlocks({ markdown, pages: pdf.lines }) : []
    : blocks(markdown, { source: true });
  const windows = [], frequency = new Map();
  for (const [i, part] of parts.entries()) {
    const section = part.section.slice(-180);
    const head = terms(section);
    // A heading is shared by all its paragraphs. Keep overlapping excerpts
    // inside their own paragraph (or PDF page), including code and equations.
    for (let at = 0; at < part.text.length; at += 720) {
      const text = part.text.slice(at, at + 900);
      const body = terms(text);
      for (const key of body) frequency.set(key, (frequency.get(key) || 0) + 1);
      windows.push({ i, at, text, body, head, section, page: part.page });
      if (at + 900 >= part.text.length) break;
    }
  }
  const index = { markdown, source, windows, frequency };
  indexes.set(root, index);
  return index;
}

export function originalWindow(root, block, offset) {
  if (!root?.markdown) return;
  return indexFor(root).windows.find(w => w.i + 1 === block && w.at === offset);
}

const generic = new Set("原文 文章 论文 文档 材料 教程 本文 作者 哪里 位于 怎么 哪一 提到 讲到 说过 这个 概念 刚才 具体 解释 回到 章节 之前 举例 意思 为什么 体现 讲解 内容 用到 作用 什么 文中 对应 一下 是怎 这个 关系 那个 问题 original paper document article text source where does about chapter section page refer used example explain earlier".split(" "));
function keywords(value) {
  return [...terms(String(value || "").slice(0, 640))].filter(k => !generic.has(k)).slice(0, 36);
}

export function studyMode(question = "") {
  if (/不(?:用|必|要|看|管|参考).{0,5}(?:原文|论文|文章)|撇开|跳出|换个话题|脱离|单独讲|\b(?:unrelated|independently|ignore the (?:article|paper))\b/i.test(question)) return "independent";
  if (/原文|原论文|这篇|文中|论文[中里]|作者|第.{1,6}[章节页]|出处|原始材料|核对|查证|矛盾|\b(?:article|source text|paper|chapter|original|page \d+|verify)\b/i.test(question)) return "source";
  if (/怎么.{0,8}(?:学|走|讲|扯|聊)到|为什么.{0,8}(?:学|讲|聊)到|学习路径|最初.{0,6}(?:问题|目标)|how did we get here/i.test(question)) return "path";
  if (/重新讲|从头|没(?:有)?(?:听|看)?懂|再讲|换个例子|再举|from scratch|explain again|another example/i.test(question)) return "reteach";
  if (/之前|上次|讲过|前面|区别|比较|联系|对比|\b(?:previous|earlier|compare|difference)\b/i.test(question)) return "compare";
  return "local";
}

// Only explicit requests may fall back to the entry selection of a deep
// branch. An unrelated question must not retrieve the lesson it started in.
export function documentContext(root, lineage, origin, explicit) {
  if (!root?.markdown || lineage[0]?.id !== root.id || root.extensions?.github || root.extensions?.local_project) return;
  const parent = lineage.at(-1);
  if (!explicit && ((parent === root && root.markdown.length < 5000) || (lineage.length > 4 && !origin.selected_text))) return;
  const page = Number(/第\s*(\d+)\s*页|\bpage\s*(\d+)/i.exec(origin.question || "")?.slice(1).find(Boolean));
  const question = keywords(origin.question), selection = keywords(origin.selected_text);
  const direct = new Set([...question, ...selection]);
  const referBack = explicit && (!direct.size || /这个|这里|这句|这段|这一|最初|上述|刚才|它|那个|前面|\b(?:this|that|it)\b/i.test(origin.question || ""));
  const hints = referBack && parent !== root ? keywords(`${parent.title || ""} ${parent.origin?.selected_text || ""} ${parent.origin?.question || ""}`) : [];
  const entry = referBack ? keywords(lineage[1]?.origin?.selected_text) : [];
  if (!direct.size && !explicit) return;
  const { windows, frequency } = indexFor(root);
  const ranked = [];
  /** @type {[string[], number][]} */
  const groups = [[question, 5], [selection, 4], [hints, 2], [entry, 1]];
  for (const w of windows) {
    if (page && (root.source || root.extensions?.pdf) && w.page !== page) continue;
    let score = 0, matches = 0, exact = false;
    const seen = new Set();
    for (const [keys, weight] of groups) {
      for (const key of keys) {
        if (seen.has(key) || !(w.body.has(key) || w.head.has(key))) continue;
        seen.add(key);
        const rarity = Math.min(3, 1 + Math.log((windows.length + 1) / (1 + (frequency.get(key) || 0))));
        score += weight * rarity * ((w.body.has(key) ? 1 : 0) + (w.head.has(key) ? 1.3 : 0));
        if (direct.has(key)) {
          matches++;
          if (key === origin.selected_text?.trim().toLowerCase() || /^[a-z][\w.-]{2,}$/i.test(key)) exact = true;
        }
      }
    }
    if (!explicit && !exact && matches < 2) continue;
    if (score || (page && w.page === page)) ranked.push({ w, score, matches });
  }
  ranked.sort((a, b) => Number(!!b.matches) - Number(!!a.matches) || b.score - a.score);
  const hits = [], best = ranked[0];
  for (const { w, score, matches } of ranked) {
    if ((best.matches && !matches) || score < best.score * 0.35) break;
    if (hits.some(h => h.text === w.text || (h.block === w.i + 1 && Math.abs(h.offset - w.at) < 900))) continue;
    hits.push({ section: w.section, page: w.page, block: w.i + 1, offset: w.at, text: w.text });
    if (hits.length === (explicit ? 3 : 1)) break;
  }
  return hits.length || explicit ? hits : undefined;
}

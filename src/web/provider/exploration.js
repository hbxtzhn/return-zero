// Keep the optional trailer out of streaming Markdown, even if its delimiter
// is split across chunks. No extra request, and no parsing of earlier prose.
const marker = "\n<!--return-zero-next:";

export function withExploration(messages, onExplore) {
  if (onExplore) messages[0].content += '\nAfter the complete answer, optionally append exactly one final line outside fences for the study index. Copy one short key sentence (max 120 characters) verbatim from your answer as summary, list up to five exact concept names found in it, and label only coverage actually provided (intuition, derivation, example, code, comparison). Suggest up to three distinct concrete questions in the response language only if useful for the next step, a check, a limitation or the parent problem. Use an empty list for closed answers or no follow-ups. Omit the entire line for strict output formats. Use this JSON shape: <!--return-zero-next: {"summary":"…","concepts":[],"coverage":[],"questions":[]} -->';
  return messages;
}

export function questionKey(value) {
  if (typeof value !== "string") return "";
  return value.normalize("NFKC").trim().replace(/\?+$/, "").trim()
    .replace(/\s+/g, " ").replace(/(?<=\p{Script=Han}) | (?=\p{Script=Han})/gu, "");
}

export function questionsOf(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set(), questions = [];
  for (const item of value.slice(0, 8)) {
    if (typeof item !== "string" || item.length > 160 || /[<>\r\n\x00-\x1f]|https?:\/\//i.test(item)) continue;
    const text = item.trim();
    const key = questionKey(text).toLowerCase();
    if (key.length < 3 || seen.has(key) || !/[?？]$/.test(text)) continue;
    seen.add(key);
    questions.push(text);
    if (questions.length === 3) break;
  }
  return questions;
}

// Keep only material that can be recovered from the visible answer. Check
// again on read for imported documents or body edits made by older clients.
export function studyIndex(raw, markdown) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || !markdown) return;
  const quote = (s, max) => typeof s === "string" && s.trim().length >= 2 && s.length <= max
    && !/[<>\x00-\x1f]|https?:\/\/|data:/i.test(s) && markdown.includes(s.trim());
  const summary = quote(raw.summary, 120) ? raw.summary.trim() : "";
  const concepts = Array.isArray(raw.concepts) ? [...new Set(raw.concepts.slice(0, 8).filter(s => quote(s, 48)).map(s => s.trim()))].slice(0, 5) : [];
  if (!summary && !concepts.length) return;
  const coverage = summary ? ["intuition", "derivation", "example", "code", "comparison"].filter(k => Array.isArray(raw.coverage) && raw.coverage.slice(0, 8).includes(k)) : [];
  return { summary, concepts, coverage };
}

export async function* explorationStream(chunks, onExplore) {
  if (!onExplore) { yield* chunks; return; }
  let buffer = "";
  for await (const chunk of chunks) {
    buffer += chunk;
    const start = buffer.lastIndexOf(marker);
    if (start >= 0) {
      if (start) yield buffer.slice(0, start);
      buffer = buffer.slice(start);
      // Bound malformed metadata without rendering private machine output.
      if (buffer.length > 2400) buffer = marker + "invalid";
      continue;
    }
    let keep = Math.min(buffer.length, marker.length - 1);
    while (keep && !buffer.endsWith(marker.slice(0, keep))) keep--;
    if (buffer.length > keep) yield buffer.slice(0, buffer.length - keep);
    buffer = buffer.slice(buffer.length - keep);
  }
  if (!buffer.startsWith(marker)) { if (buffer) yield buffer; return; }
  const end = buffer.indexOf("-->");
  if (end >= 0 && buffer.slice(end + 3).trim()) { yield buffer; return; }
  if (end < 0) return;
  let raw;
  try { raw = JSON.parse(buffer.slice(marker.length, end)); } catch { return; }
  const questions = questionsOf(Array.isArray(raw) ? raw : raw?.questions);
  if (questions.length || raw?.summary || raw?.concepts) onExplore(questions, raw);
}

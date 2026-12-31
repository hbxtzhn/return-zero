// Project the rendered text back to Markdown's reading order. A KaTeX
// formula exposes several copies of the same expression. Count it once and
// map a match inside it to the entire displayed formula.
export function passageRange(content, reference, pdf = false) {
  const legacy = typeof reference === "string";
  const { passage, section } = legacy ? { passage: reference } : reference;
  const prefix = pdf ? reference.prefix?.replace(/\s+/g, "") : reference.prefix;
  const suffix = pdf ? reference.suffix?.replace(/\s+/g, "") : reference.suffix;
  const quote = passage?.replace(/\s+/g, pdf ? "" : " ").trim();
  if (!quote) return null;
  let text = "", heading = "";
  const spans = [];
  function append(node, value, offset, atom = false) {
    spans.push({ node, start: text.length, end: text.length + value.length, offset, atom, heading });
    text += value;
  }
  function walk(node) {
    if (node.nodeType === Node.TEXT_NODE) {
      const raw = node.data;
      if (pdf) {
        for (const m of raw.matchAll(/\S+/g)) append(node, m[0], m.index);
        return;
      }
      if (!/\s{2,}|[\r\n\t]/.test(raw)) { if (raw) append(node, raw, 0); return; }
      for (const m of raw.matchAll(/\S+|\s+/g)) append(node, /\s/.test(m[0]) ? " " : m[0], m.index);
      return;
    }
    if (/^H[1-6]$/.test(node.tagName)) heading = node.textContent.trim().slice(0, 100);
    if (node.matches(".katex")) {
      const tex = node.querySelector('annotation[encoding="application/x-tex"]')?.textContent;
      if (tex) { append(node, `$${tex.replace(/\s+/g, " ")}$`, 0, true); return; }
    }
    if (!pdf && (node.matches("br") || (node.matches("td,th") && node.previousElementSibling))) text += " ";
    for (const child of node.childNodes) walk(child);
  }
  walk(content);
  // Older links may contain Markdown list markers absent from the DOM.
  const needle = legacy ? quote.replace(/^(?:[-+*]|\d+\.) /, "").slice(0, 80) : quote;
  if (!needle) return null;
  let best = -1, score = -1, tied = false, spanIndex = 0;
  for (let i = text.indexOf(needle); i !== -1; i = text.indexOf(needle, i + 1)) {
    while (spans[spanIndex]?.end <= i) spanIndex++;
    const rank = Number(!!section && spans[spanIndex]?.heading === section)
      + Number(!!prefix && text.endsWith(prefix, i)) + Number(!!suffix && text.startsWith(suffix, i + needle.length));
    if (rank > score) { best = i; score = rank; tied = false; }
    else if (rank === score) tied = true;
  }
  if (best < 0 || tied) return null;
  const start = spans.find(s => s.end > best);
  const end = spans.find(s => s.end >= best + needle.length);
  if (!start || !end) return null;
  const range = document.createRange();
  if (start.atom) range.setStartBefore(start.node);
  else range.setStart(start.node, start.offset + best - start.start);
  if (end.atom) range.setEndAfter(end.node);
  else range.setEnd(end.node, end.offset + best + needle.length - end.start);
  return range;
}

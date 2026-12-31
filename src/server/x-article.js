// FxTwitter supplies Draft-style blocks. Interpret ranges on the original
// string, before inserting Markdown escapes or link destinations.
const MISSING = "（这部分内容请到原帖查看）";
const VIDEO = "（这条帖子有视频，请到原帖观看）";

/** @param {unknown} value */
function list(value) {
  return Array.isArray(value) ? value : [];
}

/** @param {unknown} value */
function key(value) {
  return typeof value === "string" || typeof value === "number" ? String(value) : "";
}

/** @param {unknown} value */
function destination(value) {
  if (typeof value !== "string" || !/^https?:\/\//i.test(value)) return "";
  try {
    const url = new URL(value);
    return url.origin + (url.pathname + url.search + url.hash).replace(/[()[\]\\]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  } catch {
    return "";
  }
}

/** @param {string} text */
function unsafeBrackets(text) {
  if (/\][(:]|\\[\[\]]/.test(text)) return true;
  let depth = 0;
  for (const c of text) {
    if (c === "[") depth++;
    if (c === "]" && --depth < 0) return true;
  }
  return depth !== 0;
}

/** Decide on the whole block: styles can split a link or a math expression.
 * @param {string} text @param {boolean} brackets */
function escaper(text, brackets) {
  const math = /\$[\s\S]*\$/.test(text);
  return (/** @type {string} */ part) => part.replace(/[\\`*<]|~(?=~)|&(?=#?\w+;)|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, "\\$&")
    .replace(/\$/g, math ? "\\$" : "$")
    .replace(/\|/g, text.includes("\n") ? "\\|" : "|")
    // Backslash-escaped brackets are display math delimiters in this app.
    .replace(/\[/g, brackets ? "&#91;" : "[").replace(/\]/g, brackets ? "&#93;" : "]")
    .replace(/^( {0,3})(#{1,6}(?=\s|$)|>|[-+](?=\s|$)|-(?=--)|=(?==*\s*$))/gm, "$1\\$2")
    .replace(/^( {0,3}\d{1,9})([.)])(?=\s|$)/gm, "$1\\$2")
    .replace(/^(?: {4}|\t)/gm, "&#32;   ")
    .replace(/\n/g, "  \n");
}

/** Keep punctuation outside emphasis so that e.g. a closing Chinese
 * quote before another word doesn't turn the stars into literal text.
 * @param {string} text @param {number} stars @param {(s: string) => string} plain */
function styled(text, stars, plain) {
  if (!stars) return plain(text);
  const marker = "*".repeat(stars);
  return text.split("\n").map((line) => {
    const middle = line.replace(/^[\s\p{P}\p{S}]+|[\s\p{P}\p{S}]+$/gu, "");
    if (!middle) return plain(line);
    const at = line.indexOf(middle);
    return plain(line.slice(0, at)) + marker + plain(middle) + marker + plain(line.slice(at + middle.length));
  }).join("  \n");
}

/** @param {string} text @param {any} block @param {Map<string, any>} entities */
function inline(text, block = {}, entities = new Map()) {
  // Split crossing styles at their boundaries, keeping each link outermost.
  /** @type {Map<number, { bold: number, italic: number, open: string, close: string }>} */
  const changes = new Map();
  const at = (/** @type {number} */ offset) => {
    const change = changes.get(offset) ?? { bold: 0, italic: 0, open: "", close: "" };
    changes.set(offset, change);
    return change;
  };
  at(text.length);
  let until = 0;
  let brackets = unsafeBrackets(text) || (/-list-item$/.test(key(block.type)) && /^\[[ xX]\]\s/.test(text));
  const links = list(block.entityRanges).filter((range) => Number.isInteger(range?.offset));
  // GFM autolinks include following Chinese prose and even Markdown escapes.
  // Give bare URLs an explicit destination, unless X already supplied one.
  for (const match of text.matchAll(/https?:\/\/[\w.:/?#@!$&'()*+,;=%~-]+/gi)) {
    const url = match[0].replace(/[.,;:!?']+$/, "").replace(/\)$/, (c) => match[0].includes("(") ? c : "");
    links.push({ offset: match.index, length: url.length, bare: url });
  }
  links.sort((a, b) => a.offset - b.offset);
  for (const range of [...list(block.inlineStyleRanges), ...links]) {
    const { offset, length, style } = range ?? {};
    if (!Number.isInteger(offset) || !Number.isInteger(length) || offset < 0 || length <= 0) continue;
    const end = offset + length;
    if (end > text.length) continue;
    const type = typeof style === "string" ? style.toLowerCase() : "";
    if (type === "bold" || type === "italic") {
      at(offset)[type] += 1;
      at(end)[type] -= 1;
    } else if (offset >= until) {
      const entity = entities.get(key(range.key));
      const url = entity?.type === "LINK" ? destination(entity.data?.url) : destination(range.bare);
      if (!url) continue;
      brackets ||= unsafeBrackets(text.slice(offset, end));
      at(offset).open = "[";
      at(end).close = `](${url})`;
      until = end;
    }
  }
  const plain = escaper(text, brackets);
  let result = "", bold = 0, italic = 0, start = 0, stars = 0;
  for (const [end, change] of [...changes].sort(([a], [b]) => a - b)) {
    bold += change.bold;
    italic += change.italic;
    const next = (bold ? 2 : 0) + (italic ? 1 : 0);
    // Adjacent runs of the same style would leave literal stars in the text.
    if (end < text.length && stars === next && !change.open && !change.close) continue;
    result += styled(text.slice(start, end), stars, plain);
    if (change.open && result.endsWith("!")) result = result.slice(0, -1) + "\\!";
    result += change.close + change.open;
    stars = next;
    start = end;
  }
  return result;
}

/** @param {any} media */
function image(media) {
  const info = media?.media_info ?? media;
  if (/video|animatedgif/i.test(key(info?.__typename))) return VIDEO;
  const url = destination(info?.original_img_url);
  return url ? `![配图](${url})` : MISSING;
}

/** @param {string} text */
function code(text) {
  let fence = "```";
  for (const run of text.match(/`+/g) ?? []) if (run.length >= fence.length) fence = run + "`";
  return `${fence}\n${text}\n${fence}`;
}

/** Preserve X's language and fences unless an open fence would swallow later blocks.
 * @param {unknown} value */
function markdown(value) {
  if (typeof value !== "string" || !value.trim()) return MISSING;
  let fence = "";
  for (const line of value.split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!marker) continue;
    const run = marker[1] || "";
    if (!fence) fence = run;
    else if (run.startsWith(fence) && !marker[2]?.trim()) fence = "";
  }
  return fence ? code(value) : value;
}

/** @param {any} entity @param {Map<string, any>} media */
function atomic(entity, media) {
  const data = entity?.data;
  switch (entity?.type) {
    case "DIVIDER": return "---";
    case "TWEET": return /^\d+$/.test(key(data?.tweetId)) ? `[查看帖子](https://x.com/i/status/${data.tweetId})` : MISSING;
    case "VIDEO": return VIDEO;
    case "MARKDOWN": return markdown(data?.markdown);
    case "MEDIA": return list(data?.mediaItems).map((item) => image(media.get(key(item?.mediaId)))).join("\n\n") || MISSING;
    default: return MISSING;
  }
}

/** @param {any} article @param {string} post */
export function readArticle(article, post) {
  const { blocks, entityMap } = article?.content ?? {};
  const entities = new Map(list(entityMap).map((entry) => [key(entry?.key), entry?.value]));
  const media = new Map(list(article?.media_entities).map((item) => [key(item?.media_id), item]));
  entities.delete("");
  media.delete("");
  const parts = [];
  /** @type {number[]} Each ancestor's marker sets its children's indentation. */
  const counters = [];
  for (const block of list(blocks)) {
    const text = typeof block?.text === "string" ? block.text : "";
    const type = block?.type;
    if (!text.trim() && type !== "atomic") continue;
    const isList = type === "ordered-list-item" || type === "unordered-list-item";
    if (parts.length) parts.push(counters.length && isList ? "\n" : "\n\n");
    if (!isList) counters.length = 0;
    let body = inline(text, block, entities);
    if (type === "atomic") {
      const items = list(block.entityRanges).map((range) => atomic(entities.get(key(range?.key)), media));
      body = [body.trim(), items.join("\n\n") || MISSING].filter(Boolean).join("\n\n");
    } else if (type === "code-block" || type === "code") body = code(text);
    else if (type === "blockquote") body = body.replace(/^/gm, "> ");
    else if (type === "header-one" || type === "header-two" || type === "header-three") {
      // A leading number inside a heading cannot start a list.
      const prefix = type === "header-one" ? "# " : type === "header-two" ? "## " : "### ";
      body = prefix + body.replace(/^( {0,3}\d{1,9})\\([.)])/, "$1$2");
    } else if (isList) {
      const depth = Number.isInteger(block.depth) && block.depth >= 0 ? Math.min(block.depth, counters.length, 8) : 0;
      const number = type === "ordered-list-item" ? (counters[depth] || 0) + 1 : 0;
      counters.length = depth;
      const indent = counters.map((n) => " ".repeat(n ? String(n).length + 2 : 2)).join("");
      counters.push(number);
      const marker = number ? `${number}. ` : "- ";
      body = indent + marker + body.replace(/\n/g, "\n" + indent + " ".repeat(marker.length));
    }
    parts.push(body);
  }
  if (!parts.length) return null;
  const title = typeof article.title === "string" ? article.title.trim() : "";
  const cover = article.cover_media;
  const lead = post.replace(/https?:\/\/(?:www\.)?x\.com\/i\/article\/(\d+)\b(?:[?#][\w%&=.-]*)?/gi,
    (url, id) => !article.id || key(article.id) === id ? "" : url).trim();
  const markdown = [cover && Object.keys(cover).length ? image(cover) : "", inline(lead), parts.join("")].filter(Boolean).join("\n\n");
  return { title, heading: title && "# " + inline(title), markdown };
}

import { Readability } from "@mozilla/readability";

/*
 * Web page → Markdown, in the browser. Readability picks the article out of
 * the page; a small walker turns its HTML into the Markdown the canvas
 * renders: fenced code that keeps its whitespace and language, inline code,
 * emphasis, nested and ordered lists, simple tables, lazy-loaded images, and
 * TeX from MathML alt text. WeChat articles skip Readability and read
 * #js_content directly.
 */

const BLOCK_TAGS = new Set([
  "address", "article", "aside", "blockquote", "center", "dd", "details", "div", "dl", "dt", "fieldset",
  "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "li",
  "main", "nav", "ol", "p", "pre", "section", "summary", "table", "tbody", "td", "tfoot", "th", "thead",
  "tr", "ul",
]);
const DROP_TAGS = "script,style,noscript,template,iframe,svg,canvas,form,button,input,select,textarea,object,embed,video,audio";
const LAZY_IMAGE_ATTRS = ["data-src", "data-original", "data-actualsrc", "data-lazy-src", "data-original-src", "data-url"];
const MIN_TEXT_CHARS = 80;

/**
 * @typedef {{ title: string, markdown: string, siteName: string, byline: string, published: string, images: string[] }} Article
 */

/**
 * @param {string} html
 * @param {URL} pageUrl
 * @returns {Article}
 */
export function extractArticle(html, pageUrl) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  setBase(doc, pageUrl);
  fixLazyImages(doc, pageUrl);

  const wechat = doc.querySelector("#js_content");
  const meta = pageMeta(doc, html, !!wechat);

  /** @type {Element | null} */
  let root = null;
  let readable = null;
  if (wechat) {
    root = wechat;
  } else {
    try {
      readable = new Readability(/** @type {Document} */ (doc.cloneNode(true)), { keepClasses: true, charThreshold: 200 }).parse();
    } catch {
      readable = null;
    }
    if (readable?.content) {
      root = new DOMParser().parseFromString(`<body>${readable.content}</body>`, "text/html").body;
    } else {
      root = doc.querySelector("article") || doc.querySelector("main") || doc.querySelector(".ltx_document") || doc.querySelector("#content") || doc.body;
    }
  }

  const title = cleanLine(meta.title || readable?.title || "");
  const siteName = cleanLine(meta.siteName || readable?.siteName || "");
  // Readability sometimes takes a whole affiliation block for the byline.
  const rawByline = cleanLine(meta.byline || readable?.byline || "");
  const byline = rawByline.length <= 60 && !/@|https?:/.test(rawByline) ? rawByline : "";
  const published = formatDate(meta.published || readable?.publishedTime || "");
  if (!root) return { title, markdown: "", siteName, byline, published, images: [] };

  const clone = /** @type {Element} */ (root.cloneNode(true));
  clone.querySelectorAll(DROP_TAGS).forEach((el) => el.remove());
  // WeChat code snippets carry a separate line-number column.
  clone.querySelectorAll("ul.code-snippet__line-index").forEach((el) => el.remove());

  const ctx = { baseUrl: pageUrl, images: /** @type {string[]} */ ([]), skipTitle: title };
  const body = blocksOf(clone, ctx).join("\n\n");
  const plain = body.replace(/!\[[^\]]*]\([^)]+\)/g, "").replace(/[#*_`>\-[\]()|]/g, "").replace(/\s+/g, "");
  if (plain.length < MIN_TEXT_CHARS && !ctx.images.length) return { title, markdown: "", siteName, byline, published, images: [] };

  const head = [];
  if (title) head.push(`# ${escapeInline(title)}`);
  const source = sourceLine(pageUrl, { siteName, byline, published });
  if (source) head.push(source);
  const markdown = `${[...head, body].filter(Boolean).join("\n\n").replace(/\n{3,}/g, "\n\n").trim()}\n`;
  return { title, markdown, siteName, byline, published, images: [...new Set(ctx.images)] };
}

/** @param {URL} pageUrl @param {{ siteName: string, byline: string, published: string }} info */
function sourceLine(pageUrl, { siteName, byline, published }) {
  const label = siteName || pageUrl.hostname.replace(/^www\./, "");
  const parts = [`[${escapeInline(label)}](${markdownUrl(pageUrl.href)})`];
  if (byline && byline !== siteName) parts.push(escapeInline(byline));
  if (published) parts.push(published);
  return `*Source: ${parts.join(" · ")}*`;
}

/** @param {Document} doc @param {URL} pageUrl */
function setBase(doc, pageUrl) {
  doc.querySelectorAll("base").forEach((el) => el.remove());
  const base = doc.createElement("base");
  base.setAttribute("href", pageUrl.href);
  (doc.head || doc.documentElement).prepend(base);
}

/**
 * Lazy loaders keep the real address in a data attribute. Addresses are made
 * absolute against the page here, because a parsed document resolves
 * relative ones against this app, not the article's site.
 * @param {Document} doc @param {URL} pageUrl
 */
function fixLazyImages(doc, pageUrl) {
  for (const img of doc.querySelectorAll("img")) {
    const lazy = LAZY_IMAGE_ATTRS.map((name) => img.getAttribute(name)).find((value) => value && absoluteHttpUrl(value, pageUrl));
    let src = lazy || img.getAttribute("src") || "";
    if (!absoluteHttpUrl(src, pageUrl)) {
      src = (img.getAttribute("srcset") || img.getAttribute("data-srcset") || "").split(",")[0]?.trim().split(/\s+/)[0] || "";
    }
    const absolute = absoluteHttpUrl(src, pageUrl);
    if (absolute) img.setAttribute("src", absolute);
    else img.removeAttribute("src");
  }
  for (const link of doc.querySelectorAll("a[href]")) {
    const href = link.getAttribute("href") || "";
    if (href.startsWith("#")) continue;
    const absolute = absoluteHttpUrl(href, pageUrl);
    if (absolute) link.setAttribute("href", absolute);
    else link.removeAttribute("href");
  }
}

/** @param {Document} doc @param {string} html @param {boolean} wechat */
function pageMeta(doc, html, wechat) {
  const metaContent = (/** @type {string} */ selector) => cleanLine(doc.querySelector(selector)?.getAttribute("content") || "");
  if (wechat) {
    const created = /var\s+ct\s*=\s*"(\d{9,11})"/.exec(html)?.[1] || /create_time\s*[:=]\s*['"]?(\d{9,11})/.exec(html)?.[1] || "";
    return {
      title: cleanLine(doc.querySelector("#activity-name")?.textContent) || metaContent("meta[property='og:title']") || cleanLine(doc.title),
      siteName: cleanLine(doc.querySelector("#js_name")?.textContent) || metaContent("meta[property='og:site_name']") || "WeChat",
      byline: metaContent("meta[name='author']") || cleanLine(doc.querySelector("#js_author_name")?.textContent),
      published: created ? new Date(Number(created) * 1000).toISOString() : cleanLine(doc.querySelector("#publish_time")?.textContent),
    };
  }
  return {
    title: metaContent("meta[property='og:title']") || cleanLine(doc.querySelector("h1")?.textContent) || cleanLine(doc.title),
    siteName: metaContent("meta[property='og:site_name']") || metaContent("meta[name='application-name']"),
    byline: metaContent("meta[name='author']") || metaContent("meta[property='article:author']"),
    published: metaContent("meta[property='article:published_time']") || metaContent("meta[name='date']") || metaContent("meta[itemprop='datePublished']") || cleanLine(doc.querySelector("time[datetime]")?.getAttribute("datetime")),
  };
}

/** @param {string} value */
function formatDate(value) {
  const text = cleanLine(value);
  if (!text) return "";
  const time = Date.parse(text);
  if (Number.isFinite(time)) return new Date(time).toISOString().slice(0, 10);
  return /^\d{4}[-/年]\d{1,2}[-/月]\d{1,2}/.test(text) ? text.slice(0, 20) : "";
}

/**
 * @typedef {{ baseUrl: URL, images: string[], skipTitle: string }} WalkContext
 */

/**
 * Block-level Markdown for a container: runs of inline content become
 * paragraphs, block children become their own blocks.
 * @param {Element} node @param {WalkContext} ctx @returns {string[]}
 */
function blocksOf(node, ctx) {
  /** @type {string[]} */
  const out = [];
  /** @type {Node[]} */
  let run = [];
  const flush = () => {
    if (!run.length) return;
    const text = inlineOf(run, ctx).trim();
    if (text) out.push(text);
    run = [];
  };
  for (const child of node.childNodes) {
    if (child.nodeType === Node.ELEMENT_NODE && isBlock(/** @type {Element} */ (child))) {
      flush();
      out.push(...blockOf(/** @type {Element} */ (child), ctx));
    } else if (child.nodeType === Node.TEXT_NODE || child.nodeType === Node.ELEMENT_NODE) {
      run.push(child);
    }
  }
  flush();
  return out.filter((block) => block.trim());
}

/** @param {Element} el */
function isBlock(el) {
  const tag = el.tagName.toLowerCase();
  if (BLOCK_TAGS.has(tag)) return true;
  // An inline wrapper (WeChat nests everything in spans) holding blocks is a block.
  return !!el.querySelector?.("p,div,section,pre,ul,ol,table,blockquote,h1,h2,h3,h4,h5,h6,figure");
}

/** @param {Element} el @param {WalkContext} ctx @returns {string[]} */
function blockOf(el, ctx) {
  const tag = el.tagName.toLowerCase();
  if (/^h[1-6]$/.test(tag)) {
    const text = inlineOf([...el.childNodes], ctx).replace(/\s*\n\s*/g, " ").trim();
    if (!text) return [];
    if (ctx.skipTitle && cleanLine(el.textContent) === ctx.skipTitle) {
      ctx.skipTitle = "";
      return [];
    }
    return [`${"#".repeat(Number(tag[1]))} ${text}`];
  }
  if (tag === "pre") return [codeBlock(el)];
  if (tag === "hr") return ["---"];
  if (tag === "blockquote") {
    const inner = blocksOf(el, ctx).join("\n\n");
    return inner ? [inner.split("\n").map((line) => (line ? `> ${line}` : ">")).join("\n")] : [];
  }
  if (tag === "ul" || tag === "ol") return [listOf(el, ctx, 0)].filter(Boolean);
  if (tag === "table") return tableOf(el, ctx);
  if (tag === "figure") {
    const caption = el.querySelector("figcaption");
    caption?.remove();
    const blocks = blocksOf(el, ctx);
    const text = caption ? inlineOf([...caption.childNodes], ctx).trim() : "";
    if (text) blocks.push(`*${text}*`);
    return blocks;
  }
  if (tag === "figcaption") {
    const text = inlineOf([...el.childNodes], ctx).trim();
    return text ? [`*${text}*`] : [];
  }
  return blocksOf(el, ctx);
}

/** @param {Element} pre */
function codeBlock(pre) {
  const codes = [...pre.children].filter((child) => child.tagName.toLowerCase() === "code");
  const language = codeLanguage(pre) || codes.map(codeLanguage).find(Boolean) || "";
  const text = codes.length > 1 ? codes.map(codeText).join("\n") : codeText(pre);
  const body = text.replace(/ /g, " ").replace(/^\n+|\s+$/g, "");
  const longest = Math.max(2, ...[...body.matchAll(/`+/g)].map((match) => match[0].length));
  const fence = "`".repeat(longest + 1);
  return `${fence}${language}\n${body}\n${fence}`;
}

/** Text of a code element with <br> as newlines. @param {Element} el */
function codeText(el) {
  const clone = /** @type {Element} */ (el.cloneNode(true));
  clone.querySelectorAll("br").forEach((br) => br.replaceWith("\n"));
  return clone.textContent || "";
}

/** @param {Element} el */
function codeLanguage(el) {
  const fromClass = /(?:^|\s)(?:language|lang)-([\w+#.-]+)/.exec(el.getAttribute("class") || "")?.[1] || "";
  const fromData = el.getAttribute("data-lang") || el.getAttribute("data-language") || "";
  return (fromClass || fromData).toLowerCase().replace(/[^\w+#.-]/g, "");
}

/** @param {Element} list @param {WalkContext} ctx @param {number} depth @returns {string} */
function listOf(list, ctx, depth) {
  const ordered = list.tagName.toLowerCase() === "ol";
  let number = Number(list.getAttribute("start") || 1) || 1;
  const lines = [];
  for (const item of list.children) {
    if (item.tagName.toLowerCase() !== "li") continue;
    const marker = ordered ? `${number++}.` : "-";
    const pad = " ".repeat(marker.length + 1);
    /** @type {Node[]} */
    const inline = [];
    /** @type {string[]} */
    const nested = [];
    for (const child of item.childNodes) {
      if (child.nodeType === Node.ELEMENT_NODE && ["ul", "ol"].includes(/** @type {Element} */ (child).tagName.toLowerCase())) {
        nested.push(listOf(/** @type {Element} */ (child), ctx, depth + 1));
      } else if (child.nodeType === Node.ELEMENT_NODE && isBlock(/** @type {Element} */ (child))) {
        nested.push(blockOf(/** @type {Element} */ (child), ctx).join("\n\n"));
      } else {
        inline.push(child);
      }
    }
    const first = inlineOf(inline, ctx).trim();
    const rest = nested.filter(Boolean).map((block) => block.split("\n").map((line) => (line ? pad + line : line)).join("\n"));
    if (!first && !rest.length) continue;
    const head = first ? `${marker} ${first.split("\n").join(`\n${pad}`)}` : `${marker} ${rest.shift()?.trimStart() || ""}`;
    lines.push([head, ...rest].join("\n"));
  }
  return lines.join("\n");
}

/** Simple tables become GFM tables; anything with merged cells or blocks inside reads as rows of text. @param {Element} table @param {WalkContext} ctx @returns {string[]} */
function tableOf(table, ctx) {
  const rows = [...table.querySelectorAll("tr")].filter((row) => row.closest("table") === table);
  if (!rows.length) return blocksOf(table, ctx);
  const cells = rows.map((row) => [...row.children].filter((cell) => /^t[hd]$/i.test(cell.tagName)));
  const complex = cells.some((row) => row.some((cell) => Number(cell.getAttribute("colspan") || 1) > 1 || Number(cell.getAttribute("rowspan") || 1) > 1 || cell.querySelector("table,pre,ul,ol,p+p")));
  if (complex) {
    return cells.map((row) => row.map((cell) => inlineOf([...cell.childNodes], ctx).replace(/\s*\n\s*/g, " ").trim()).filter(Boolean).join(" · ")).filter(Boolean);
  }
  const width = Math.max(...cells.map((row) => row.length));
  if (!width) return [];
  const text = cells.map((row) => {
    const values = row.map((cell) => inlineOf([...cell.childNodes], ctx).replace(/\s*\n\s*/g, " ").replace(/\|/g, "\\|").trim());
    while (values.length < width) values.push("");
    return `| ${values.join(" | ")} |`;
  });
  const separator = `| ${Array(width).fill("---").join(" | ")} |`;
  return [[text[0], separator, ...text.slice(1)].join("\n")];
}

/** @param {Node[]} nodes @param {WalkContext} ctx */
function inlineOf(nodes, ctx) {
  const out = nodes.map((node) => inlineNode(node, ctx)).join("");
  return out.replace(/[ \t]*\n[ \t]*/g, "\n").replace(/[ \t]{2,}/g, " ").replace(/\n{2,}/g, "\n");
}

/** @param {Node} node @param {WalkContext} ctx @returns {string} */
function inlineNode(node, ctx) {
  if (node.nodeType === Node.TEXT_NODE) return escapeInline((node.nodeValue || "").replace(/[\s ]+/g, " "));
  if (node.nodeType !== Node.ELEMENT_NODE) return "";
  const el = /** @type {Element} */ (node);
  const tag = el.tagName.toLowerCase();
  const inner = () => [...el.childNodes].map((child) => inlineNode(child, ctx)).join("");
  switch (tag) {
    case "br":
      return "\n";
    case "img": {
      const src = absoluteHttpUrl(el.getAttribute("src"), ctx.baseUrl);
      if (!src) return "";
      ctx.images.push(src);
      const alt = cleanLine(el.getAttribute("alt") || el.getAttribute("title") || "image").replace(/[[\]]/g, "");
      return `![${alt || "image"}](${markdownUrl(src)})`;
    }
    case "a": {
      const text = inner().trim();
      const href = absoluteHttpUrl(el.getAttribute("href"), ctx.baseUrl);
      if (!text) return "";
      if (!href || text.startsWith("![")) return text;
      return `[${text}](${markdownUrl(href)})`;
    }
    case "strong":
    case "b":
      return wrap(inner(), "**");
    case "em":
    case "i":
    case "cite":
      return wrap(inner(), "*");
    case "del":
    case "s":
    case "strike":
      return wrap(inner(), "~~");
    case "code":
    case "kbd":
    case "samp":
    case "tt": {
      const text = (el.textContent || "").replace(/\s+/g, " ");
      if (!text.trim()) return "";
      const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((match) => match[0].length));
      const fence = "`".repeat(longest + 1);
      const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
      return `${fence}${pad}${text}${pad}${fence}`;
    }
    case "math": {
      const tex = (el.getAttribute("alttext") || "").trim();
      if (!tex) return escapeInline(el.textContent || "");
      return el.getAttribute("display") === "block" ? `\n$$${tex}$$\n` : `$${tex}$`;
    }
    case "pre":
      return `\n${codeBlock(el)}\n`;
    default:
      return inner();
  }
}

/** Emphasis markers hug the text; whitespace moves outside them. @param {string} text @param {string} marker */
function wrap(text, marker) {
  const match = /^(\s*)([\s\S]*?)(\s*)$/.exec(text);
  if (!match || !match[2]) return text;
  if (match[2].startsWith(marker) && match[2].endsWith(marker)) return text;
  return `${match[1]}${marker}${match[2]}${marker}${match[3]}`;
}

/** @param {string} text */
function escapeInline(text) {
  return String(text).replace(/([\\`*_[\]<])/g, "\\$1");
}

/** Spaces and parentheses would end a Markdown link early. @param {string} url */
function markdownUrl(url) {
  return url.replace(/ /g, "%20").replace(/\(/g, "%28").replace(/\)/g, "%29");
}

/** @param {unknown} value @param {URL} baseUrl */
export function absoluteHttpUrl(value, baseUrl) {
  const raw = String(value || "").trim();
  if (!raw || raw.startsWith("data:") || raw.startsWith("javascript:")) return "";
  try {
    const url = new URL(raw, baseUrl);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : "";
  } catch {
    return "";
  }
}

/** @param {unknown} value */
function cleanLine(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

/** The address a Markdown image refers to, as emitted above. @param {string} url */
export function markdownImageUrl(url) {
  return markdownUrl(url);
}

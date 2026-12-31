/**
 * The HTML shell as the server serves it. The static build's index.html is the
 * template; the server adds page-specific preload hints and:
 * - <meta name="rh-host" content="server"> so the client picks its mode
 *   synchronously at boot,
 * - <meta name="robots" content="noindex,nofollow">,
 * - per-document <title> and Open Graph text for document addresses.
 * Inline scripts are left byte-for-byte alone, so the CSP hashes stay valid.
 */

import { mayHaveMath } from "../core/math-fonts.js";

/** @typedef {{version: string, assets: string[], server: string[], document: string[], fonts: string[]}} Preloads */

/** @param {Uint8Array | null} bytes @param {string} html @returns {Preloads | null} */
export function readPreloads(bytes, html) {
  if (!bytes) return null;
  try {
    const data = JSON.parse(new TextDecoder().decode(bytes));
    if (!/^[a-f0-9]{12}$/.test(data.version) || !html.includes(`src="./app.js?v=${data.version}"`)) return null;
    for (const list of [data.assets, data.server, data.document, data.fonts]) {
      if (!Array.isArray(list) || !list.every(name => typeof name === "string")) return null;
    }
    return data;
  } catch {
    return null;
  }
}

/** @param {string} html @param {Preloads | null} data @param {boolean} documentPage @param {any} hole */
export function addPreloads(html, data, documentPage, hole) {
  if (!data) return html;
  const modules = documentPage ? [...data.server, ...data.document] : data.server;
  const tags = modules.map(name => `<link rel="modulepreload" href="./${escapeAttr(name)}">`);
  if (documentPage) {
    tags.push(`<link rel="preload" as="style" href="./katex.css?v=${data.version}">`);
    tags.push(`<link rel="preload" as="script" href="./dompurify.js?v=${data.version}">`);
    if (hole && mayHaveMath(hole)) {
      for (const name of data.fonts) tags.push(`<link rel="preload" as="font" type="font/woff2" crossorigin href="./${escapeAttr(name)}">`);
    }
  }
  return html.replace("</head>", () => tags.join("\n") + "\n</head>");
}

export const SITE_NAME = "Return Zero";
const SITE_TITLE = `${SITE_NAME} — an infinite canvas for learning`;
const SITE_DESCRIPTION = `${SITE_NAME} is an infinite canvas for learning. Open a document, ask from selections, and branch your understanding.`;
const SITE_SUMMARY = `Open a document, ask from selections, and branch your understanding on an infinite canvas.`;
const DESCRIPTION_LENGTH = 120;

/** @param {unknown} value */
export function escapeAttr(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** @param {string} html */
export function cspFromShell(html) {
  const match = /<meta http-equiv="Content-Security-Policy" content="([^"]*)">/.exec(html);
  return match ? match[1].replace(/&quot;/g, "\"").replace(/&#39;/g, "'").replace(/&amp;/g, "&") : "";
}

/** Strips the hosted site's own canonical address and images, and marks the shell as server-hosted. @param {string} html */
export function prepareShellTemplate(html) {
  let out = String(html);
  out = out.replace(/<link rel="canonical"[^>]*>\n?/g, "");
  out = out.replace(/<meta property="og:url"[^>]*>\n?/g, "");
  out = out.replace(/<meta property="og:image"[^>]*>\n?/g, "");
  out = out.replace(/<meta name="twitter:image"[^>]*>\n?/g, "");
  out = out.replace(/(<title>)[^<]*(<\/title>)/, `$1${escapeAttr(SITE_TITLE)}$2`);
  out = out.replace(/(<meta name="description" content=")[^"]*(">)/, `$1${escapeAttr(SITE_DESCRIPTION)}$2`);
  out = out.replace(/(<meta property="og:title" content=")[^"]*(">)/, `$1${escapeAttr(SITE_TITLE)}$2`);
  out = out.replace(/(<meta property="og:description" content=")[^"]*(">)/, `$1${escapeAttr(SITE_SUMMARY)}$2`);
  out = out.replace(/(<meta name="twitter:title" content=")[^"]*(">)/, `$1${escapeAttr(SITE_TITLE)}$2`);
  out = out.replace(/(<meta name="twitter:description" content=")[^"]*(">)/, `$1${escapeAttr(SITE_SUMMARY)}$2`);
  out = out.replace(/(<meta name="twitter:card" content=")[^"]*(">)/, '$1summary$2');
  const siteNameTag = `<meta property="og:site_name" content="${escapeAttr(SITE_NAME)}">`;
  if (/<meta property="og:site_name"[^>]*>/.test(out)) {
    out = out.replace(/<meta property="og:site_name"[^>]*>/, () => siteNameTag);
  } else {
    out = out.replace(/(<meta property="og:type"[^>]*>)/, (match) => `${match}\n${siteNameTag}`);
  }
  const head = '<meta name="rh-host" content="server">\n<meta name="robots" content="noindex,nofollow">';
  if (!/<meta charset="utf-8">/.test(out)) throw new Error("The web shell has no <meta charset> to anchor server meta tags.");
  out = out.replace(/<meta charset="utf-8">/, `<meta charset="utf-8">\n${head}`);
  return out;
}

/**
 * @param {string} template A prepared template.
 * @param {{ title?: string, description?: string } | null} doc
 */
export function renderShell(template, doc) {
  if (!doc) return template;
  const title = String(doc.title || "").trim() || "Untitled";
  const description = String(doc.description || "").trim();
  let out = template;
  const escapedTitle = escapeAttr(title);
  out = out.replace(/<title>[^<]*<\/title>/, () => `<title>${escapedTitle} · ${escapeAttr(SITE_NAME)}</title>`);
  out = out.replace(/(<meta property="og:title" content=")[^"]*(">)/, (_match, prefix, suffix) => `${prefix}${escapedTitle}${suffix}`);
  out = out.replace(/(<meta name="twitter:title" content=")[^"]*(">)/, (_match, prefix, suffix) => `${prefix}${escapedTitle}${suffix}`);
  if (description) {
    const escapedDescription = escapeAttr(description);
    out = out.replace(/(<meta name="description" content=")[^"]*(">)/, (_match, prefix, suffix) => `${prefix}${escapedDescription}${suffix}`);
    out = out.replace(/(<meta property="og:description" content=")[^"]*(">)/, (_match, prefix, suffix) => `${prefix}${escapedDescription}${suffix}`);
    out = out.replace(/(<meta name="twitter:description" content=")[^"]*(">)/, (_match, prefix, suffix) => `${prefix}${escapedDescription}${suffix}`);
  }
  out = out.replace(/(<meta property="og:type" content=")[^"]*(">)/, "$1article$2");
  return out;
}

/** The first ~120 characters of a document's root, as plain text. @param {any} hole */
export function documentMeta(hole) {
  const root = Array.isArray(hole?.nodes) ? hole.nodes.find((node) => node?.id === hole.root_id) : null;
  const title = String(hole?.title || root?.title || "").trim();
  // A leading heading repeats the title; the summary starts after it.
  const body = String(root?.markdown || "").replace(/^\s*#{1,6}\s+[^\n]*\n?/, "");
  let text = markdownToPlainText(body);
  if (title && text.startsWith(title)) text = text.slice(title.length).trim();
  return { title, description: truncate(text, DESCRIPTION_LENGTH) };
}

/** @param {string} markdown */
export function markdownToPlainText(markdown) {
  return markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\$\$[\s\S]*?\$\$/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(?:#{1,6}|>|[-*+]|\d+[.)])\s+/gm, "")
    .replace(/[*_~`|]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** @param {string} text @param {number} max */
function truncate(text, max) {
  const chars = Array.from(text);
  if (chars.length <= max) return text;
  return `${chars.slice(0, max - 1).join("").trimEnd()}…`;
}

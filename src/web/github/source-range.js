import { encodedPath } from "./repository.js";

export const canParse = path => /\.[cm]?[jt]sx?$/i.test(path);
export const canExpand = (start, end, lines) => end - start < 400 && lines.slice(start - 1, end).join("\n").length <= 32000;

// Acorn is already used for JS. Load the TypeScript/JSX grammar only when
// one of those files actually needs parsing. Neither parser evaluates code.
export async function parseProgram(path, lines) {
  if (!canParse(path) || lines.length > 10000) return null;
  const code = lines.join("\n");
  if (code.length > 160000) return null;
  try {
    if (/\.[cm]?js$/i.test(path)) {
      const { parse } = await import("acorn");
      return parse(code, { ecmaVersion: "latest", sourceType: "module", locations: true, allowHashBang: true });
    }
    const { parse } = await import("@babel/parser");
    /** @type {import("@babel/parser").ParserOptions["plugins"]} */
    const plugins = ["estree"];
    if (/\.[cm]?tsx?$/i.test(path)) plugins.push("typescript");
    if (/x$/i.test(path)) plugins.push("jsx");
    return parse(code, { sourceType: "module", plugins, attachComment: false }).program;
  } catch { return null; }
}

export function locationOf(source, href) {
  if (typeof href !== "string" || !/^[\w-]+\/[\w.-]+$/.test(source?.repo) || /\/\.{1,2}$/.test(source.repo) || !/^[a-f0-9]{40}$/i.test(source.commit)) return null;
  const base = `https://github.com/${source.repo}/blob/${source.commit}/`;
  if (!href.startsWith(base)) return null;
  const m = /^([^()\s<>#?]+)#L([1-9]\d{0,5})(?:-L([1-9]\d{0,5}))?$/.exec(href.slice(base.length));
  if (!m) return null;
  try {
    const path = decodeURIComponent(m[1]), start = Number(m[2]), end = Number(m[3] || m[2]);
    if (encodedPath(path) !== m[1] || /(^|\/)(?:\.{1,2})?(\/|$)|[\x00-\x1f\\]/.test(path) || end < start || end - start >= 400) return null;
    return { path, start, end };
  } catch { return null; }
}

export function excerpt(source, path, lines, start, end) {
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start || end > lines.length || !canExpand(start, end, lines)) return null;
  return { title: `${path}:${start}` + (end > start ? `–${end}` : ""),
    code: lines.slice(start - 1, end).join("\n"),
    href: `https://github.com/${source.repo}/blob/${source.commit}/${encodedPath(path)}#L${start}` + (end > start ? `-L${end}` : "") };
}

const fn = /^(?:FunctionDeclaration|FunctionExpression|ArrowFunctionExpression)$/;
// An enclosing function may be a callback or a class method. Keep the line
// that names it, including export and variable declarations when present.
export function enclosingFunction(program, start, end) {
  let best;
  const stack = [[program, null]];
  while (stack.length) {
    const [node, parent] = stack.pop();
    if (!node?.type || !node.loc || node.loc.end.line < end) continue;
    if (fn.test(node.type)) {
      const wrapper = /^(?:VariableDeclarator|Property|MethodDefinition|ExportNamedDeclaration|ExportDefaultDeclaration)$/.test(parent?.type) ? parent : node;
      if (wrapper.loc.start.line <= start && (!best || wrapper.end - wrapper.start < best.end - best.start)) best = wrapper;
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) { for (const item of value) if (item?.type) stack.push([item, node]); }
      else if (value?.type) stack.push([value, node]);
    }
  }
  return best ? { start: best.loc.start.line, end: best.loc.end.line } : null;
}

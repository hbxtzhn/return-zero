import { imports, resolveModule } from "./discover.js";
import { encodedPath } from "./repository.js";
import { parseProgram } from "./source-range.js";

// Work only with the bounded set of files already fetched for this commit.
// An import, an event registration and a direct call are distinct evidence.
const functionNode = /^(FunctionDeclaration|FunctionExpression|ArrowFunctionExpression)$/;
export function analyze(file, program, paths) {
  const bindings = new Map(), defs = new Map(), dependencies = [];
  for (const statement of program.body) {
    const relative = statement.source?.value;
    if (typeof relative === "string" && /^\.{1,2}\//.test(relative)) {
      const target = resolveModule(file, relative, paths);
      if (!target) continue;
      dependencies.push({ target, line: statement.loc.start.line, end: statement.loc.end.line });
      for (const spec of statement.specifiers || []) {
        if (spec.type === "ImportSpecifier" && spec.importKind !== "type" && statement.importKind !== "type") bindings.set(spec.local.name, { target, name: spec.imported.name });
        if (spec.type === "ImportDefaultSpecifier" && statement.importKind !== "type") bindings.set(spec.local.name, { target, name: "default" });
      }
    }
    const node = statement.declaration || statement;
    const exported = statement.type === "ExportNamedDeclaration" || statement.type === "ExportDefaultDeclaration";
    const declare = (name, fn) => {
      if (name && name.length <= 100 && functionNode.test(fn?.type)) defs.set(name, { file, name, exported, fn, calls: [] });
    };
    if (node.type === "FunctionDeclaration") declare(statement.type === "ExportDefaultDeclaration" ? "default" : node.id?.name, node);
    if (node.type === "VariableDeclaration" && node.kind === "const") {
      for (const item of node.declarations) declare(item.id.name, item.init);
    }
  }
  // Only connect factory-local siblings declared directly in the same body.
  const nested = [];
  for (const outer of defs.values()) {
    const scope = new Map();
    for (const node of outer.fn.body.type === "BlockStatement" ? outer.fn.body.body : []) {
      const add = (name, fn) => {
        if (name && name.length <= 100 && functionNode.test(fn?.type)) scope.set(name, { file, name, fn, scope, calls: [] });
      };
      if (node.type === "FunctionDeclaration") add(node.id?.name, node);
      if (node.type === "VariableDeclaration" && node.kind === "const") {
        for (const item of node.declarations) add(item.id.name, item.init);
      }
    }
    nested.push(...scope.values());
  }
  return { bindings, defs, dependencies, nested };
}

function traceCalls(def, modules, allowUnloaded = false) {
  const module = modules.get(def.file);
  const shadow = new Set();
  function names(pattern) {
    if (!pattern) return;
    if (pattern.name) shadow.add(pattern.name);
    else if (pattern.type === "ObjectPattern") for (const p of pattern.properties) names(p.value || p.argument);
    else if (pattern.type === "ArrayPattern") pattern.elements.forEach(names);
    else names(pattern.left || pattern.argument);
  }
  if (def.fn.type === "FunctionExpression") names(def.fn.id);
  def.fn.params.forEach(names);
  const pending = [def.fn.body];
  while (pending.length) {
    const node = pending.pop();
    if (!node?.type) continue;
    if (node.type === "VariableDeclarator") names(node.id);
    if (node.type === "CatchClause") names(node.param);
    if (functionNode.test(node.type) || node.type === "ClassDeclaration") { names(node.id); continue; }
    if (node.type === "CallExpression") {
      const event = ["listen", "addEventListener"].includes(node.callee.property?.name);
      const target = event ? node.arguments[node.callee.property.name === "listen" ? 2 : 1] : node.callee;
      if (target?.type === "Identifier") {
        const link = def.scope ? null : module.bindings.get(target.name);
        const next = link ? modules.get(link.target)?.defs.get(link.name) ||
          (allowUnloaded && !modules.has(link.target) && link.name ? { file: link.target, name: link.name, exported: true } : null)
          : (def.scope || module.defs).get(target.name);
        if (next && next !== def && (!link || next.exported)) {
          def.calls.push({ next, local: target.name, event, line: target.loc.start.line });
        }
      }
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) pending.push(...value);
      else if (value?.type) pending.push(value);
    }
  }
  def.calls = def.calls.filter(c => !shadow.has(c.local)).sort((a, b) => a.line - b.line);
}

// Resolve calls inside the visible range without loading every dependency.
// Imported targets are checked against the selected file before opening.
export function callsInRange(path, program, paths, start, end) {
  if (!program) return [];
  const file = analyze(path, program, paths);
  const modules = new Map([[path, file]]), found = new Map();
  for (const def of [...file.defs.values(), ...file.nested]) {
    if (def.fn.loc.end.line < start || def.fn.loc.start.line > end) continue;
    traceCalls(def, modules, true);
    for (const call of def.calls) {
      if (call.line < start || call.line > end) continue;
      const { file: target, name, fn } = call.next;
      const key = JSON.stringify([target, name, fn?.start]);
      if (!found.has(key)) found.set(key, { target, name, local: call.local, line: call.line, loc: fn?.loc });
    }
  }
  return [...found.values()].sort((a, b) => a.line - b.line).slice(0, 24);
}

export async function addGuide(result, repository, sources, language, candidates, tour = "") {
  const { paths, commit, repo } = repository;
  const files = new Map(sources.map(f => [f.path, f]));
  const modules = new Map(), edges = [];
  const { snippets } = result.source;
  const base = `https://github.com/${repo}/blob/${commit}/`;
  const collected = sources.map(f => ({ path: f.path, ref: snippets.findIndex(s => s.href.startsWith(base + encodedPath(f.path) + "#")) }));
  const index = path => collected.findIndex(f => f.path === path);
  const tree = new Set(paths);
  let remaining = 24000;
  function evidence(path, line, end) {
    const lines = repository.cached(path);
    if (!lines || line < 1 || !lines[line - 1]) return -1;
    end = Math.min(end, lines.length, line + 15);
    const range = `L${line}` + (end > line ? `-L${end}` : "");
    const href = base + encodedPath(path) + "#" + range;
    const prior = snippets.findIndex(s => s.href === href);
    if (prior >= 0) return prior;
    const code = lines.slice(line - 1, end).join("\n");
    if (code.length > Math.min(remaining, 3000)) return -1;
    remaining -= code.length;
    return snippets.push({ href, code, title: `${path}:${line}` + (end > line ? `–${end}` : "") }) - 1;
  }
  for (const file of sources) {
    const path = file.path, lines = repository.cached(path);
    if (!lines) continue;
    const program = await parseProgram(path, lines);
    if (program) modules.set(path, analyze(path, program, tree));
    const deps = modules.get(path)?.dependencies || [];
    if (!modules.has(path) && /\.(?:[cm]?[jt]sx?|py|svelte|vue)$/i.test(path)) {
      for (const [i, line] of lines.entries()) {
        if (line.length > 3000 || !/^\s*(?:import|export|from)\b/.test(line)) continue;
        for (const target of imports(path, line, tree).keys()) deps.push({ target, line: i + 1, end: i + 1, hint: true });
      }
    }
    for (const dep of deps) {
      const from = index(path), to = index(dep.target);
      if (to < 0 || from === to || edges.some(e => e.from === from && e.to === to)) continue;
      const ref = evidence(path, dep.line, dep.end);
      if (ref >= 0) edges.push({ from, to, ref, hint: !!dep.hint });
    }
  }
  const lessons = [];
  for (const line of tour.slice(0, 4000).split(/\r?\n/)) {
    const match = /^\s*\[\[(\d+):(\d+)(?:-(\d+))?\]\]\s+(.{1,180})$/.exec(line);
    if (!match) continue;
    const file = Number(match[1]) - 1, source = sources[file];
    const start = Number(match[2]), end = Number(match[3] || start);
    if (!source || start < source.first || end < start || end - start >= 16 || end >= source.first + source.lines.length) continue;
    const ref = evidence(source.path, start, end);
    if (ref >= 0 && !lessons.some(s => s.ref === ref)) lessons.push({ file, ref, label: match[4].trim() });
    if (lessons.length === 6) break;
  }
  const order = collected.map((_, i) => i).sort((a, b) => collected[a].ref - collected[b].ref);
  const directory = [...new Set([...files.keys(), ...candidates])].sort();
  result.source.guide = { files: collected, edges, order, lessons, directory, total: paths.length, truncated: repository.truncated };
  const title = language === "en" ? "Source guide" : "源码导览";
  const entry = `[${title}](${result.baseUrl}#return-zero-guide)`;
  const heading = /^#\s+[^\n]+\n/.exec(result.markdown)?.[0] || "";
  result.markdown = `${heading}\n${entry}\n\n${result.markdown.slice(heading.length).trimStart()}`.trimStart();
  return result;
}

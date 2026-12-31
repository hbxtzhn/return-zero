// A small, question-specific slice of the repository. Imports are hints
// for navigation only. Every subsequent read must still be in the SHA tree.
const script = /\.(?:[cm]?[jt]sx?|svelte|vue|py)$/i;
const declaration = /^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\*?|def|fn|func|class|const|let|var)\s+([\w$]+)/;
const names = text => text.match(/[a-zA-Z_$][\w$]{2,}/g) || [];
const directory = file => file.slice(0, file.lastIndexOf("/") + 1);

export function resolveModule(file, relative, tree, unlisted = null) {
  const parts = directory(file).split("/").filter(Boolean);
  for (const part of relative.split("/")) {
    if (part === "..") { if (!parts.length) return; parts.pop(); }
    else if (part !== ".") parts.push(part);
  }
  const base = parts.join("/");
  const paths = ["", ".ts", ".js", ".tsx", ".jsx", ".mjs", ".py", "/index.ts", "/index.js", "/__init__.py"].map(ext => base + ext);
  return paths.find(p => tree.has(p)) || unlisted?.(paths);
}

export function imports(file, text, tree, unlisted = null) {
  const found = new Map();
  function add(relative, symbols) {
    const path = resolveModule(file, relative, tree, unlisted);
    if (path) found.set(path, new Set([...(found.get(path) || []), ...names(symbols)]));
  }
  if (file.endsWith(".py")) {
    for (const m of text.matchAll(/^\s*from\s+(\.*)([\w.]+)\s+import\s+([^\n]+)/gm)) {
      add("../".repeat(Math.max(0, m[1].length - 1)) + m[2].replaceAll(".", "/"), m[3]);
    }
  } else {
    for (const m of text.matchAll(/(?:\b(?:import|export)\s+(?:type\s+)?(?:\{([^}]{0,3000})\}|([\w$]+))\s+from\s*|\bfrom\s*|\b(?:import|require)\s*\(?\s*)["'](\.{1,2}\/[^"'\n]+)["']/g)) {
      add(m[3], m[1] || m[2] || "");
    }
  }
  return found;
}

// Spend at most two full-file reads, first on a likely definition and then
// on a caller. Header probes share one deadline and use two workers.
export async function discover(repository, files, symbols, signal) {
  const tree = new Set(repository.paths);
  const known = new Set(files.map(f => f.path));
  const dirs = new Map(), defined = new Set(), deps = new Map();
  for (const file of files) {
    if (!script.test(file.path)) continue;
    const dir = directory(file.path);
    dirs.set(dir, (dirs.get(dir) || 0) + 1);
    for (const line of file.lines) {
      const name = declaration.exec(line)?.[1];
      if (name) defined.add(name);
    }
    const full = repository.cached(file.path) || file.lines;
    const body = new Set(names(file.lines.join("\n")));
    for (const [path, imported] of imports(file.path, full.join("\n"), tree)) {
      if (known.has(path) || !script.test(path)) continue;
      const dep = deps.get(path) || { path, score: 0, symbols: new Set() };
      dep.score += 3;
      for (const name of imported) {
        if (!body.has(name)) continue;
        dep.symbols.add(name);
        dep.score += symbols.includes(name) ? 6 : /^[A-Z][A-Z_]+$/.test(name) ? 2 : 0.2;
      }
      deps.set(path, dep);
    }
  }
  const ranked = [...deps.values()].sort((a, b) => b.score - a.score);
  // Prefer siblings in the directory containing the most seed files. The
  // definition we already intend to read needs no separate header probe.
  const byLocality = (a, b) => dirs.get(directory(b)) - dirs.get(directory(a));
  const candidates = new Set(ranked.slice(1).filter(d => dirs.has(directory(d.path))).map(d => d.path).sort(byLocality));
  if (defined.size && candidates.size < 8) {
    for (const [dir] of [...dirs].sort((a, b) => b[1] - a[1])) {
      for (const path of repository.paths) {
        if (candidates.size >= 8) break;
        if (path !== ranked[0]?.path && !known.has(path) && script.test(path) && dir === directory(path)) candidates.add(path);
      }
    }
  }
  const queue = [...candidates].slice(0, 8);
  const controller = new AbortController();
  const budget = AbortSignal.timeout(4500);
  const probe = AbortSignal.any([budget, controller.signal, ...(signal ? [signal] : [])]);
  async function inspect() {
    while (queue.length && !probe.aborted && defined.size) {
      const path = queue.shift();
      try {
        const header = await repository.header(path, probe);
        const refs = new Set();
        for (const [source, bindings] of imports(path, header, tree)) {
          if (!known.has(source)) continue;
          for (const name of bindings) if (defined.has(name) || symbols.includes(name)) refs.add(name);
        }
        if (refs.size) {
          const score = [...refs].reduce((sum, name) => sum + (symbols.includes(name) ? 4 : 1), 0);
          callers.push({ path, symbols: refs, score });
        }
      } catch (err) {
        signal?.throwIfAborted();
        if ([401, 403, 429].includes(err.status)) throw err;
        // A server without byte ranges can still supply the known imports.
      }
    }
  }
  const callers = [];
  try { await Promise.all([inspect(), inspect()]); }
  finally { controller.abort(); }
  signal?.throwIfAborted();
  callers.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  const result = new Map();
  for (const dep of [ranked[0], ...callers, ...ranked.slice(1)]) {
    if (!dep || result.has(dep.path)) continue;
    result.set(dep.path, [...dep.symbols]);
    if (result.size === 2) break;
  }
  return result;
}

// Prefer nearby complete declarations to an arbitrary fixed amount of
// leading context. Keep the actual match in view even for very long bodies.
export function sourceWindow(lines, words) {
  const wanted = new Set(words.map(w => w.toLowerCase()));
  // Non-Latin keywords also occur in comments and in translated source.
  const phrases = words.filter(w => /[^\x00-\x7f]/.test(w));
  let top = 0, center = 0;
  const starts = [];
  for (const [i, line] of lines.entries()) {
    const name = declaration.exec(line)?.[1];
    if (name) starts.push(i);
    let score = phrases.filter(w => line.includes(w)).length;
    if (/^\s*(?:import\b|from\b|\/\/|#|\*)/.test(line) && !score) continue;
    for (const token of new Set(names(line))) {
      if (!wanted.has(token.toLowerCase())) continue;
      score += name === token ? 5 : line.includes(token + "(") ? 3 : 1;
    }
    if (score > top) { top = score; center = i; }
  }
  const first = starts.filter(i => i <= center && center - i < 130).at(-1);
  let lo = first ?? Math.max(0, center - 45);
  const last = starts.find(i => i > center) ?? lines.length;
  if (last - lo <= 180) {
    const extra = Math.min(45, 180 - (last - lo));
    lo = starts.find(i => i >= lo - extra && i < lo) ?? lo;
  } else lo = Math.max(0, center - 45);
  // Long/minified prefixes must not crowd out the selected line.
  let before = 0;
  for (let i = center; i >= lo; i--) {
    before += lines[i].length + 1;
    if (before > 9000) { lo = Math.min(center, i + 1); break; }
  }
  return lo;
}

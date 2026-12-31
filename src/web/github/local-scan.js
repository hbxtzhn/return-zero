import { imports, sourceWindow } from "./discover.js";
import { projectTerms } from "./project-query.js";

const source = /\.(?:[cm]?[jt]sx?|rs|py|go|java|kt|rb|php|swift|c|cpp|cs|h|hpp|vue|svelte|scala|lua|sh|dart|zig|exs?)$/i;
const manifest = /^(?:package\.json|cargo\.toml|pyproject\.toml|go\.mod|pom\.xml|build\.gradle(?:\.kts)?|CMakeLists\.txt|pubspec\.yaml)$/i;
const readme = /^readme(?:\.md|\.txt|\.rst)?$/i;
const skipped = /^(?:node_modules|vendor|dist|build|target|coverage|__pycache__|venv|out|bin-debug|bower_components|Pods|generated|cache)$/i;
const sensitive = /(?:^|[\/_.-])(?:secrets?|credentials?|passwords?|private[-_]?keys?|tokens?|env|config|settings)(?:[\/_.-]|$)|\.min\./i;
const entry = /(?:^|\/)(?:main|index|server|app|cli|start|__main__)\./i;
const maxBytes = 512 * 1024;
const maxPaths = 4000;
const maxDepth = 10;

function safeName(name) {
  return name && !name.startsWith(".") && !/[\/\\:\x00-\x1f`\u202a-\u202e\u2066-\u2069]/.test(name) && !skipped.test(name) && !sensitive.test(name);
}

function allowed(path) {
  return !!path && path.length <= 240 && path.split("/").every(safeName) && (source.test(path) || manifest.test(path) || readme.test(path));
}

function hits(text, words) {
  const lower = text.toLowerCase();
  return words.reduce((count, word) => count + Number(lower.includes(word)), 0);
}

function score(path, words) {
  return hits(path, words) * 25 + (/^(src|lib|app|packages)(\/|$)/i.test(path) ? 6 : 0)
    + (entry.test(path) ? 8 : 0) - (/\b(test|tests|fixtures|examples)\b/i.test(path) ? 8 : 0) - path.split("/").length;
}

// Reopen only safe relative names below the granted handle. Never trust a cached
// path as authority. Browsers can invalidate handles after a rename or deletion.
async function directoryAt(root, path) {
  let dir = root;
  for (const name of path ? path.split("/") : []) {
    if (!safeName(name)) throw new Error("无效的项目目录。");
    dir = await dir.getDirectoryHandle(name);
  }
  return dir;
}

function missing(error) {
  return ["NotFoundError", "TypeMismatchError", "NotReadableError"].includes(error?.name);
}

// Keep a bounded index of relative names and declaration locations, never file bodies.
// Refresh visited directories in full, retaining unvisited subtrees as search hints.
async function collect(root, index, words, followup, signal) {
  const paths = new Set(index.map(item => item.path).filter(allowed));
  const priority = new Set([""]);
  for (const item of index) {
    if (paths.has(item.path) && hits(`${item.path} ${item.symbols || ""}`, words)) {
      priority.add(item.path.slice(0, Math.max(0, item.path.lastIndexOf("/"))));
    }
  }
  const queue = [...priority].slice(0, 12);
  const seen = new Set();
  let entries = 0;
  const budget = followup ? 8000 : 2500;
  while (queue.length && seen.size < (followup ? 80 : 20) && entries < budget) {
    signal?.throwIfAborted();
    const path = queue.shift();
    if (seen.has(path)) continue;
    seen.add(path);
    const prefix = path ? `${path}/` : "";
    const fresh = new Set();
    const children = [];
    try {
      const dir = await directoryAt(root, path);
      for await (const handle of dir.values()) {
        if (++entries > budget) break;
        const name = handle.name;
        if (!safeName(name) || prefix.length + name.length > 240) continue;
        const relative = prefix + name;
        if (handle.kind === "directory" && relative.split("/").length <= maxDepth) children.push(relative);
        if (handle.kind === "file" && allowed(relative)) fresh.add(relative);
      }
    } catch (error) {
      if (!path || !missing(error)) throw error;
    }
    if (entries <= budget) {
      for (const old of paths) if (old.startsWith(prefix) && !old.slice(prefix.length).includes("/")) paths.delete(old);
    }
    for (const next of fresh) paths.add(next);
    if (children.length) {
      const next = children.filter(child => !seen.has(child) && !priority.has(child));
      queue.push(...next);
      queue.sort((a, b) => Number(priority.has(b)) - Number(priority.has(a)) || score(b, words) - score(a, words));
      queue.length = Math.min(queue.length, 100);
    }
    // Stop the first read near the entry points. Follow-ups descend farther
    // for less obvious symbols but revisit known matches first.
    if (!followup && [...paths].some(p => source.test(p) && entry.test(p)) && !queue.some(p => /^(src|app|lib)$/.test(p))) break;
    if (followup && [...fresh].some(p => source.test(p) && hits(p, words)) && !queue.some(p => priority.has(p) || hits(p, words) || /^(src|app|lib)$/.test(p))) break;
  }
  return paths;
}

async function legacyFiles(files, signal) {
  const found = new Map();
  let count = 0;
  for (const file of files) {
    if (++count % 256 === 0) await new Promise(resolve => setTimeout(resolve, 0));
    signal?.throwIfAborted();
    const path = file.webkitRelativePath?.split("/").slice(1).join("/");
    if (allowed(path) && file.size && file.size <= maxBytes) found.set(path, file);
    if (found.size >= maxPaths) break;
  }
  return found;
}

function excerpt(path, text, words, followup) {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const focus = followup ? words : ["main", "start", "run", "init"];
  const names = new Set();
  for (const [name] of text.matchAll(/[a-zA-Z_$][\w$]{2,79}/g)) {
    if (hits(name, focus)) names.add(name);
    if (names.size === 16) break;
  }
  const center = sourceWindow(lines, [...focus, ...names]);
  const first = followup ? Math.max(0, center - 3) : (lines.length > 180 || text.length > 10000 ? center : 0);
  let chars = 0;
  const selected = [];
  for (const line of lines.slice(first, first + (followup ? 90 : 180))) {
    if ((chars += line.length + 1) > (followup ? 4500 : 10000)) break;
    selected.push(line);
  }
  return { path, first: first + 1, lines: selected, partial: selected.length !== lines.length };
}

/** @param {any} options */
export async function scanFolder({ root, files, index = [], query = "", signal }) {
  const words = projectTerms(query);
  const followup = !!query;
  const legacy = root ? null : await legacyFiles(files, signal);
  const paths = legacy ? legacy.keys() : await collect(root, index, words, followup, signal);
  const read = async path => {
    if (legacy) return legacy.get(path);
    const parts = path.split("/");
    const name = parts.pop();
    const dir = await directoryAt(root, parts.join("/"));
    return (await dir.getFileHandle(name)).getFile();
  };
  return scanCandidates({ paths, index, words, followup, read, signal, allowUnlisted: !!root, limit: followup ? 40 : 14 });
}

// Public GitHub reads are restricted to a pinned tree. Reuse the same ranking
// and extraction as the local worker without sending a tree to a planner.
export async function scanRevision(repository, query, preferred, signal) {
  const words = projectTerms(query);
  const paths = [], index = [];
  for (const [i, path] of repository.paths.entries()) {
    if (i && i % 2000 === 0) {
      await new Promise(resolve => setTimeout(resolve, 0));
      signal?.throwIfAborted();
    }
    if (!allowed(path)) continue;
    const lines = repository.cached(path);
    const known = preferred.includes(path);
    if (known || lines) index.push({ path, preferred: known, symbols: lines?.slice(0, 150).join("\n").slice(0, 8000) });
    if (known || lines || paths.length < maxPaths || hits(path, words)) paths.push(path);
  }
  const read = async path => {
    const text = (await repository.read(path)).join("\n");
    return { size: new TextEncoder().encode(text).length, text: async () => text };
  };
  const result = await scanCandidates({ paths, index, words, followup: true, read, signal, allowUnlisted: false, limit: 4 });
  return result.sources;
}

/** @param {any} options */
async function scanCandidates({ paths, index, words, followup, read, signal, allowUnlisted, limit }) {
  const previous = new Map(index.map(item => [item.path, item]));
  const tree = new Set(/** @type {Iterable<string>} */ (paths));
  const ranked = [...tree].map(path => {
    const info = previous.get(path);
    const callers = Array.isArray(info?.imports) && info.imports.some(dep => typeof dep === "string" && hits(dep, words));
    const rank = score(path, words) + hits(info?.symbols || "", words) * 20 + (info?.preferred ? 10 : 0) + (callers ? 15 : 0);
    return { path, rank };
  })
    .sort((a, b) => b.rank - a.rank || a.path.localeCompare(b.path)).slice(0, maxPaths);
  const candidates = ranked.map(item => item.path);
  const code = candidates.filter(path => source.test(path));
  const order = followup ? [...candidates] : [code[0], candidates.find(p => manifest.test(p)), candidates.find(p => readme.test(p)), ...code.slice(1)].filter(Boolean);
  const results = [];
  const seen = new Set();
  const linked = new Map();
  let bytes = 0;
  while (order.length && seen.size < limit) {
    signal?.throwIfAborted();
    const path = order.shift();
    if (seen.has(path) || !allowed(path)) continue;
    seen.add(path);
    const edge = linked.get(path);
    try {
      const file = await read(path);
      if (!file.size || file.size > maxBytes || bytes + file.size > 3 * 1024 * 1024) continue;
      bytes += file.size;
      const text = await file.text();
      const cached = previous.get(path);
      previous.delete(path);
      if (!text.trim() || text.includes("\0") || /-----BEGIN [\w ]*PRIVATE KEY-----|(?:api[_-]?key|password|secret|token)["']?\s*[:=]\s*["'][^"'\n]{6,}/i.test(text)) continue;
      const unchanged = cached && cached.size === file.size && cached.modified === file.lastModified;
      const symbols = unchanged ? cached.symbols : (text.match(/\b(?:function|class|def|fn|func|const|interface)\s+[\w$]{2,64}/g) || []).slice(0, 24).map(m => m.split(/\s+/)[1]).join(" ").slice(0, 512);
      const codeFile = source.test(path);
      const matched = hits(path, words) * 3 + hits(symbols || "", words) * 2 + hits(text, words);
      // Resolve only bounded relative imports. The browser can follow a named
      // entry into a directory it has not enumerated, never outside the grant.
      const depth = edge?.depth || 0;
      const dependencies = new Map();
      if (codeFile && depth < 2 && (!followup || matched || edge || entry.test(path))) {
        const fallback = allowUnlisted ? choices => {
          const direct = choices[0];
          const guess = /\.[^/]+$/.test(direct) ? direct : direct + path.slice(path.lastIndexOf("."));
          if (guess.split("/").length <= maxDepth + 1 && allowed(guess)) return guess;
        } : null;
        for (const [target, bindings] of imports(path, text.slice(0, 48000), tree, fallback)) {
          if (!source.test(target) || !allowed(target) || seen.has(target)) continue;
          const names = [...bindings].slice(0, 12);
          const weight = hits(`${target} ${names.join(" ")}`, words);
          if (!followup || weight || matched || edge) dependencies.set(target, { depth: depth + 1, names, weight });
        }
      }
      const next = [...dependencies].sort((a, b) => b[1].weight - a[1].weight).slice(0, 3);
      for (const [target, link] of next) linked.set(target, link);
      const targets = next.map(([target]) => target);
      // Check unrelated imports after stronger filename matches on a follow-up.
      if (followup) {
        order.unshift(...targets.filter(target => linked.get(target).weight));
        order.splice(3, 0, ...targets.filter(target => !linked.get(target).weight));
      } else order.unshift(...targets);
      previous.set(path, { path, size: file.size, modified: file.lastModified, symbols, imports: targets });
      if (!tree.has(path) && candidates.length < maxPaths) candidates.push(path);
      if (followup && !matched && !edge) continue;
      const rank = (codeFile ? 20 : 0) + (followup ? matched + (edge?.weight || 0) : (entry.test(path) ? 8 : edge ? 5 : 0));
      const part = excerpt(path, text, [...words, ...(edge?.names || [])], followup);
      if (part.lines.join("").trim()) results.push({ part, rank });
      if (results.length >= (followup ? 8 : 6)) break;
    } catch (error) {
      if (!missing(error)) throw error;
      previous.delete(path);
      const at = candidates.indexOf(path);
      if (at >= 0) candidates.splice(at, 1);
    }
  }
  signal?.throwIfAborted();
  return { sources: results.sort((a, b) => b.rank - a.rank).slice(0, 4).map(item => item.part),
    index: candidates.map(path => previous.get(path) || { path }) };
}

import { Lexer, marked } from "marked";
import { repositoryArticle, repositoryPlan } from "../../core/prompts/repository-v1.js";
import { discover, sourceWindow } from "./discover.js";
import { addGuide } from "./guide.js";
import { scanFolder } from "./local-scan.js";
import { encodedPath, openRepository } from "./repository.js";

const readmeName = /^readme(?:\.[\w-]+)?$/i;
const identifiers = (text) => text.match(/[\w$]{3,}|[\p{Script=Han}]{2,}/gu) || [];
const codeFile = /\.(?:[cm]?[jt]sx?|rs|py|go|java|kt|rb|php|swift|c|cpp|cs|h|hpp|vue|svelte|scala|lua|sh|dart|zig|exs?)$/i;
const manifest = /^(?:package\.json|cargo\.toml|pyproject\.toml|go\.mod|pom\.xml|build\.gradle(?:\.kts)?|CMakeLists\.txt|pubspec\.yaml)$/i;

function entryFiles(candidates) {
  const code = candidates.filter(p => codeFile.test(p));
  return [code[0], candidates.find(p => manifest.test(p)), ...code.slice(1)].filter(Boolean);
}

function shortlist(paths, question) {
  const words = identifiers(question.toLowerCase());
  const ranked = paths.map((path) => {
    const name = path.toLowerCase();
    const score = (codeFile.test(path) ? 4 : 0) + (/^(src|lib|app|packages)\//.test(name) ? 2 : 0)
      + (/\b(main|index|server|app|cli)\./.test(name) ? 2 : 0) - (/\b(test|tests|fixtures|examples)\b/.test(name) ? 3 : 0)
      + words.filter((word) => name.includes(word)).length * 6;
    return { path, score };
  }).sort((a, b) => b.score - a.score);
  let remaining = 30000;
  const result = [];
  for (const item of ranked) {
    remaining -= item.path.length + 3;
    if (remaining < 0 || result.length === 800) break;
    result.push(item.path);
  }
  return result;
}

export function numberedSources(sources) {
  return sources.map((s, i) => ({ id: i + 1, path: s.path, lines: s.lines.map((line, n) => `${s.first + n} ${line}`).join("\n") }));
}

// Keep local paths and directory listings out of the planner. Only explicitly
// confirmed, bounded excerpts reach the selected model. Never fabricate a SHA.
export async function studyFolder(files, { provider, signal, progress, confirmFiles }) {
  progress("正在查找项目入口和清单…");
  const { sources } = files?.sources ? files : await scanFolder({ files, signal });
  signal.throwIfAborted();
  if (!sources.length) throw new Error("没有找到可用的源码或项目清单。请改选包含入口文件的目录，单个文件需在 512 KB 以内。");
  if (!await confirmFiles(sources.map(s => s.path), sources)) return null;
  signal.throwIfAborted();
  progress(`正在根据 ${sources.length} 个文件的片段生成讲解…`);
  const messages = repositoryArticle({ repo: "local", commit: "", file: null, question: "", language: provider.outputLanguage, sources: numberedSources(sources) });
  const reply = await provider.repositoryText(messages, signal);
  signal.throwIfAborted();
  return citeSources(reply, "local", "", sources, true, provider.outputLanguage);
}

function parsePlan(text) {
  try {
    const plan = JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ""));
    return {
      files: Array.isArray(plan.files) ? plan.files : [],
      symbols: Array.isArray(plan.symbols) ? plan.symbols.filter((s) => typeof s === "string" && s.length >= 3 && s.length <= 100).slice(0, 6) : [],
    };
  } catch { return { files: [], symbols: [] }; }
}

// Keep complete lines with original offsets. An explicit #L range takes priority over guessed symbols.
function selectLines(path, lines, words, start = 0, end = 0) {
  if (start && (end < start || end > lines.length)) throw new Error("指定行号超出该版本的文件范围。");
  const first = start ? Math.max(0, start - 13)
    : lines.length > 180 || lines.join("\n").length > 10000 ? sourceWindow(lines, words) : 0;
  const excerpt = [];
  let chars = 0;
  for (const line of lines.slice(first, first + 180)) {
    if ((chars += line.length + 1) > 10000) break;
    excerpt.push(line);
  }
  if (start && first + excerpt.length < end) throw new Error("所选行范围过长，请缩短后重试。");
  return { path, first: first + 1, lines: excerpt, start, end };
}

// A selected identifier can be traced from the previous public files without
// a new planning request. General questions still use the directory planner.
function followSelection(input, repository) {
  const selection = input.selection?.trim();
  if (!input.commit || !/^[A-Za-z_$][\w$]{2,79}$/.test(selection || "")) return null;
  const hits = [];
  for (const name of repository.paths) {
    const lines = repository.cached(name);
    if (!lines || !codeFile.test(name)) continue;
    if (lines.some(line => line.match(/[\w$]+/g)?.includes(selection))) hits.push(name);
  }
  return hits.length ? { files: hits.slice(0, 4), symbols: [selection] } : null;
}

function label(path) { return path.replace(/[\\`*_\[\]<>]/g, "\\$&"); }

// Convert only prose and standalone citation tokens. A closing backtick
// immediately before a reference belongs to the preceding identifier.
function linkCitations(reply, resolve) {
  function inline(text) {
    return Lexer.lexInline(text).map(token => {
      if (token.type === "codespan") {
        const ref = /^\[\[([^\]\n]+)\]\]$/.exec(token.text);
        return ref ? resolve(ref[1]) : token.raw;
      }
      if (token.type === "link" || token.type === "image") return token.text;
      if (token.type === "strong" || token.type === "em" || token.type === "del") {
        const start = token.raw.indexOf(token.text);
        return token.raw.slice(0, start) + inline(token.text) + token.raw.slice(start + token.text.length);
      }
      return token.type === "text" ? token.raw.replace(/\[\[([^\]\n]+)\]\]/g, (_, id) => resolve(id)) : token.raw;
    }).join("");
  }
  return marked.lexer(reply.trim()).map(block => block.type === "code" ? block.raw : inline(block.raw)).join("");
}

export function citeSources(reply, repo, commit, sources, partial, language = "zh") {
  const base = `https://github.com/${repo}`;
  const snippets = [];
  let rejected = false;
  function reference(file, start, end, inline = false) {
    const href = `${base}/blob/${commit}/${encodedPath(file.path)}#L${start}${end > start ? `-L${end}` : ""}`;
    const title = `${file.path}:${start}${end > start ? `–${end}` : ""}`;
    if (!snippets.some((s) => s.href === href)) {
      if (inline && snippets.length >= 24) {
        rejected = true;
        return "";
      }
      const code = file.lines.slice(start - file.first, end - file.first + 1).join("\n");
      snippets.push({ href, title, code });
    }
    if (!commit) return `\`${title}\``;
    return `[${label(title)}](${href})`;
  }
  // Only the application constructs clickable links, from ranges the model actually saw.
  const text = linkCitations(reply, (token) => {
    const match = /^(\d+):(\d+)(?:-(\d+))?$/.exec(token);
    const file = sources[Number(match?.[1]) - 1];
    const start = Number(match?.[2]);
    const end = Number(match?.[3] || start);
    if (!file || start < file.first || end < start || end - start >= 40 || end >= file.first + file.lines.length) {
      rejected = true;
      return "";
    }
    return reference(file, start, end, true);
  });
  if (!text) throw new Error("模型未返回讲解，请重试。");
  const cited = snippets.length;
  if (!commit) {
    const heading = language === "en" ? "Local source excerpts" : "本地源码片段";
    const blocks = snippets.map(({ title, code }) => `\`${title}\`\n\n${code.split("\n").map(line => `    ${line}`).join("\n")}`);
    const paths = sources.map(file => `\`${file.path}\``).join(" · ");
    return { markdown: [text, "---", `## ${heading}`, paths, ...blocks].join("\n\n"), baseUrl: "", source: null };
  }
  for (const file of sources) {
    // A pasted #L range is the reader's own selection. Keep it available even
    // if the explanation cites another part of the file or omits its citations.
    if (file.start) reference(file, file.start, file.end);
    else if (!snippets.some(s => s.href.startsWith(`${base}/blob/${commit}/${encodedPath(file.path)}#`))) {
      reference(file, file.first, file.first + Math.min(file.lines.length, 20) - 1);
    }
  }
  const footer = [`[${label(repo)} · ${commit.slice(0, 8)}](${base}/commit/${commit})`];
  if (!cited || rejected) footer.push(language === "en" ? "> Some references lack valid line numbers. Check the source guide." : "> 部分讲解缺少有效行号，请核对源码导览。");
  return { markdown: [text, "---", ...footer].join("\n\n"), baseUrl: `${base}/tree/${commit}`, source: { repo, commit, snippets } };
}

/** @param {any} input @param {any} options */
export async function studyRepository(input, { provider, serverFetch = null, signal, progress = () => {} }) {
  progress("正在确认 GitHub 版本和目录…");
  const repository = await openRepository(input, { serverFetch, signal });
  const { repo, commit, paths, path } = repository;
  const question = input.question || "";
  const candidates = shortlist(paths, question + " " + path);
  const readme = paths.find((p) => readmeName.test(p));
  const files = new Map();
  async function load(name) {
    if (!files.has(name)) files.set(name, repository.read(name));
    try { return await files.get(name); }
    catch (error) {
      signal?.throwIfAborted();
      if (name === path || [401, 403, 429].includes(error.status)) throw error;
      return null;
    }
  }
  const overview = readme ? (await load(readme))?.join("\n").slice(0, 5000) || "" : "";
  const primary = path ? await load(path) : null;
  if (primary && input.start) selectLines(path, primary, [], input.start, input.end);
  progress(`正在定位相关文件 · ${commit.slice(0, 8)}`);
  const local = followSelection(input, repository);
  const entries = entryFiles(candidates);
  // With no overview and no specific question the entry point and manifest
  // are better evidence than asking the planner to guess from a bare tree.
  const direct = !overview.trim() && !question && !path && !input.selection && entries.length;
  const plan = local || (direct ? { files: entries.slice(0, 4), symbols: [] }
    : parsePlan(await provider.repositoryText(repositoryPlan({ repo, question, paths: candidates, readme: overview, file: path }), signal)));
  const picks = [...new Set(plan.files.filter((p) => (local || candidates.includes(p)) && p !== path && p !== readme))];
  if (input.preferred && paths.includes(input.preferred) && input.preferred !== path) picks.unshift(input.preferred);
  if (!picks.length) picks.push(...entries.filter(p => p !== path).slice(0, 3));
  if (!picks.length && !path && !overview.trim()) picks.push(...candidates.filter(p => p !== readme).slice(0, 2));
  const names = [...new Set([path, ...picks.slice(0, 4), readme].filter(Boolean))];
  const words = [...plan.symbols, ...identifiers(question).slice(0, 12)];
  const sources = [];
  async function gather(list, bindings = new Map()) {
    for (const name of list) {
      progress(`正在阅读 ${name}`);
      const lines = await load(name);
      if (!lines) continue;
      const hints = [...words, ...(bindings.get(name) || [])];
      const range = input.range?.path === name && input.range.end - input.range.start < 140 ? input.range : null;
      const excerpt = range ? selectLines(name, lines, hints, range.start, range.end)
        : name === path ? selectLines(name, lines, hints, input.start, input.end) : selectLines(name, lines, hints);
      if (excerpt.lines.join("").trim()) sources.push(excerpt);
    }
  }
  await gather(names);
  if (!path && !sources.length) await gather(entries.filter(p => !files.has(p)).slice(0, 4));
  const related = await discover(repository, sources, words, signal);
  await gather(related.keys(), related);
  if (!sources.length || (path && !sources.some((s) => s.path === path))) throw new Error("没有读到可用于讲解的源码片段。");
  progress(`正在根据 ${sources.length} 个文件的片段生成讲解…`);
  const messages = repositoryArticle({ repo, commit, question, reuse: input.reuse, language: provider.outputLanguage, file: path ? { path, start: input.start, end: input.end } : null,
    sources: numberedSources(sources) });
  const reply = await provider.repositoryText(messages, signal);
  const tour = /(?:^|\n)```return-zero-tour[ \t]*\r?\n([\s\S]*?)(?:\n```[ \t]*\s*$|$)/.exec(reply);
  const result = citeSources(tour ? reply.slice(0, tour.index) : reply, repo, commit, sources, repository.truncated || paths.length > candidates.length, provider.outputLanguage);
  const guide = await addGuide(result, repository, sources, provider.outputLanguage, candidates, tour?.[1]);
  signal?.throwIfAborted();
  return guide;
}

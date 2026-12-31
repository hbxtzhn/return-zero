import { buttonMarkup } from "../../core/html/markup.js";
import { outputLanguage } from "../settings/settings.js";
import { canParse, enclosingFunction, excerpt, locationOf, parseProgram } from "./source-range.js";
import { analyze, callsInRange } from "./guide.js";
import { openRepository } from "./repository.js";

// A CSS gutter never becomes part of copied code, text offsets or prompts.
function numberLines(pre, start, end, focus) {
  pre.classList.add("repo-numbered");
  pre.dataset.lines = Array.from({ length: end - start + 1 }, (_, i) => i + start).join("\n");
  pre.style.setProperty("--source-first", String(focus.start - start));
  pre.style.setProperty("--source-last", String(focus.end - start + 1));
}

export function createSourceReader({ host, previews, canWrite, serverFetch, open, signal }) {
  // Keep a single syntax tree and path index for the mounted session.
  let cachedLines, syntaxTree, paths, pathIndex;
  function parse(path, lines) {
    if (cachedLines !== lines) {
      cachedLines = lines;
      syntaxTree = parseProgram(path, lines);
    }
    return syntaxTree;
  }
  function index(repo) {
    if (paths !== repo.paths) {
      paths = repo.paths;
      pathIndex = new Set(paths);
    }
    return pathIndex;
  }
  function mount(id, container) {
    const node = host.state.nodes.get(id) || previews.get(id);
    const meta = node?.extensions?.github;
    const original = locationOf(meta, meta?.href);
    if (!original || original.path !== meta.path) return;
    const doc = container.querySelector(".doc-content");
    const pre = doc?.querySelector("pre"), link = doc?.querySelector("a[href]");
    if (!pre || link?.href !== meta.href || doc.querySelectorAll("pre").length !== 1 || pre.classList.contains("repo-numbered")) return;
    const code = pre.querySelector("code");
    const raw = code?.textContent.replace(/\n$/, "");
    if (!raw || raw.split("\n").length !== original.end - original.start + 1) return;
    const parent = host.state.nodes.get(node.parent_id);
    const source = parent?.extensions?.github;
    const saved = source?.snippets?.find?.(s => s?.href === meta.href);
    if (saved && saved.code !== raw) return;
    numberLines(pre, original.start, original.end, original);
    const en = outputLanguage() === "en";
    const t = (zh, english) => en ? english : zh;
    const { path } = original;
    const writable = canWrite() && !previews.has(id);
    const syntax = canParse(path);
    const tools = document.createElement("div");
    tools.className = "repo-tools";
    const status = document.createElement("div");
    status.className = "repo-status";
    status.setAttribute("role", "status");
    const choices = document.createElement("div");
    choices.className = "repo-definitions";
    choices.setAttribute("data-custom-copy", "");
    doc.before(tools, choices, status);
    const { start, end } = original;
    let file, pending, targets = [];
    const action = (label, name, disabled = false) => buttonMarkup({ label, disabled, dataAttrs: { sourceAction: name } });
    const current = () => !signal.aborted && doc.isConnected && !host.disposed;
    function render() {
      tools.innerHTML = writable ? action(t("上 20 行", "20 above"), "above", start === 1) +
        action(t("下 20 行", "20 below"), "below", end === file?.length) +
        (syntax ? action(t("完整函数", "Function"), "function") + action(t("跳转定义", "Definitions"), "symbols") : "") : "";
    }
    async function load(request) {
      const repo = await openRepository(meta, { serverFetch, signal: request });
      const lines = await repo.read(path);
      request.throwIfAborted();
      if (original.end > lines.length || lines.slice(original.start - 1, original.end).join("\n") !== raw) {
        throw new Error(t("卡片与该版本源码不一致，无法定位。", "This card differs from the pinned source."));
      }
      file = lines;
      return repo;
    }
    async function jump(call, request) {
      let lines = file, loc = call.loc;
      if (call.target !== path) {
        const repo = await openRepository(meta, { serverFetch, signal: request });
        lines = await repo.read(call.target);
        const target = await parseProgram(call.target, lines);
        const def = target && analyze(call.target, target, index(repo)).defs.get(call.name);
        if (def?.exported) loc = def.fn.loc;
      }
      request.throwIfAborted();
      if (!current() || !canWrite()) return;
      if (!loc) throw new Error(t("无法确认这个导入的函数定义。", "Could not verify this imported definition."));
      const snippet = excerpt(meta, call.target, lines, loc.start.line, loc.end.line);
      if (!snippet) throw new Error(t("函数过长，请在 GitHub 中查看。", "Function too long. View it on GitHub."));
      if (snippet.href === meta.href) throw new Error(t("这段代码已包含该定义。", "Already at the definition."));
      await open(parent, snippet, { from: id, call: call.line });
    }
    async function change(name, request) {
      const close = name === "symbols" && choices.childElementCount;
      choices.replaceChildren();
      if (close || !parent || source?.commit !== meta.commit || source.repo !== meta.repo) return;
      if (name.startsWith("go-")) return jump(targets[Number(name.slice(3))], request);
      const repo = !file ? await load(request) : null;
      if (name === "symbols") {
        const program = await parse(path, file);
        const pinned = repo || await openRepository(meta, { serverFetch, signal: request });
        request.throwIfAborted();
        if (!current() || !canWrite()) return;
        targets = callsInRange(path, program, index(pinned), start, end);
        if (!targets.length) throw new Error(t("当前范围内没有可定位的直接调用，试试展开完整函数。", "No resolvable calls in view. Try the whole function."));
        choices.innerHTML = targets.map((c, i) => action(`L${c.line} · ${c.local} → ${c.target}${c.loc ? `:${c.loc.start.line}` : ""}`, `go-${i}`)).join("");
        return;
      }
      let first = start, last = end;
      if (name === "above") first = Math.max(1, first - 20);
      else if (name === "below") last = Math.min(file.length, last + 20);
      else if (name === "function") {
        const program = await parse(path, file);
        const range = enclosingFunction(program, original.start, original.end);
        if (!range) throw new Error(t("无法确认包含该片段的函数，可按行展开。", "No enclosing function found. Expand by line instead."));
        if (range.start === original.start && range.end === original.end) throw new Error(t("已显示完整函数。", "The whole function is already visible."));
        first = range.start;
        last = range.end;
      }
      request.throwIfAborted();
      if (!current() || !canWrite()) return;
      const snippet = excerpt(meta, path, file, first, last);
      if (!snippet) throw new Error(t("片段太长，请在 GitHub 查看。", "Excerpt too long. View on GitHub."));
      if (snippet.href !== meta.href) await open(parent, snippet, { from: id });
    }
    const run = async event => {
      const button = /** @type {Element} */ (event.target).closest("button");
      if (!button || !current() || !canWrite()) return;
      event.stopPropagation();
      if (pending) { pending.abort(); return; }
      const name = button.dataset.sourceAction;
      status.textContent = "";
      pending = new AbortController();
      const request = AbortSignal.any([signal, pending.signal]);
      tools.innerHTML = action(t("取消读取", "Cancel"), "cancel");
      try { await change(name, request); }
      catch (error) { if (current() && !request.aborted) status.textContent = error.message; }
      finally {
        pending = null;
        if (current() && tools.querySelector('[data-source-action="cancel"]')) render();
      }
    };
    tools.addEventListener("click", run);
    choices.addEventListener("click", run);
    render();
  }
  return mount;
}

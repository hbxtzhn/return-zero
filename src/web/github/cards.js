import { buildNodeAnsweredEvent } from "../../core/hole-host.js";
import { BRANCH_SELECTION } from "../../core/hole/ask.js";
import { DEFAULT_CHILD, DEFAULT_ROOT, placeChild } from "../../core/layout.js";
import { randomId } from "../../core/utils.js";
import { outputLanguage } from "../settings/settings.js";
import { openGuide } from "./guide-panel.js";
import { encodedPath, openRepository } from "./repository.js";
import { locationOf } from "./source-range.js";
import { createSourceReader } from "./source-reader.js";
import { citationView } from "./source-reveal.js";
import { sourceNavigation } from "./source-navigation.js";
import { scanRevision } from "./local-scan.js";
import { projectQuery } from "./project-query.js";
import { numberedSources, studyRepository } from "./study.js";

function snippetPath(source, snippet) {
  if (typeof snippet?.code !== "string" || typeof snippet?.title !== "string" || typeof snippet?.href !== "string") return null;
  return locationOf(source, snippet.href)?.path || null;
}

function sourceMarkdown({ href, code }) {
  const ticks = code.match(/`+/g) || [];
  const fence = "`".repeat(ticks.reduce((n, run) => Math.max(n, run.length + 1), 3));
  const language = /\.(js|ts|jsx|tsx|java|go|rs|py|css|c|cpp|sh|json|ruby|sql|html)#L/i.exec(href)?.[1] || "text";
  const label = outputLanguage() === "en" ? "View on GitHub" : "GitHub 原文";
  return `[${label}](${href})\n\n${fence}${language}\n${code}\n${fence}`;
}

// A citation is a normal GitHub permalink in exports, modified clicks and other hosts.
export function bindRepository({ host, canWrite, focus, serverFetch, onError }) {
  const previews = new Map();
  let opening = false, panel = null;
  async function readFile(parent, path, signal) {
    const { repo, commit } = parent.extensions.github;
    if (!canWrite()) throw new Error("Read only");
    const repository = await openRepository({ repo, commit }, { serverFetch, signal });
    const lines = await repository.read(path);
    signal.throwIfAborted();
    if (!canWrite()) throw new Error("Read only");
    let end = Math.min(40, lines.length);
    while (end && lines.slice(0, end).join("\n").length > 10000) end--;
    if (!end) throw new Error(outputLanguage() === "en" ? "Line too long to preview." : "首行过长，无法预览。");
    return { title: `${path}:1${end > 1 ? `–${end}` : ""}`, preview: true, code: lines.slice(0, end).join("\n"),
      href: `https://github.com/${repo}/blob/${commit}/${encodedPath(path)}#L1${end > 1 ? `-L${end}` : ""}` };
  }
  async function open(parent, snippet, view = {}) {
    const source = parent.extensions.github;
    const path = snippetPath(source, snippet);
    if (!path || opening || host.disposed) return;
    opening = true;
    try {
      const markdown = sourceMarkdown(snippet);
      const cards = [...host.state.nodes.values(), ...previews.values()];
      const existing = cards.find((card) => card.parent_id === parent.id && card.markdown?.slice(card.markdown.indexOf("](")) === markdown.slice(markdown.indexOf("](")));
      const meta = { repo: source.repo, commit: source.commit, path, href: snippet.href,
        ...(snippet.preview === true ? { preview: true } : {}) };
      if (existing) {
        if (!existing.extensions?.github?.href && canWrite() && !previews.has(existing.id)) {
          host.patchExtension(existing.id, "github", meta);
        }
        refresh(existing.id, view);
        return focus(existing.id);
      }
      const position = placeChild({ ...parent, size: parent.size || DEFAULT_ROOT }, BRANCH_SELECTION, {
        childrenOf: (id) => cards.filter((card) => card.parent_id === id && !card.extensions?.note?.docked),
      });
      const card = { id: randomId("node"), parent_id: parent.id, title: snippet.title, markdown, position, size: DEFAULT_CHILD };
      if (canWrite()) {
        await host.handleNodeCreate(card);
      } else {
        // A read-only visitor may inspect a snippet without writing to the document.
        previews.set(card.id, { ...card, extensions: { github: meta } });
      }
      if (host.disposed) return;
      const node = host.state.nodes.get(card.id) || previews.get(card.id);
      if (!node) return;
      host.emit(buildNodeAnsweredEvent(node));
      if (!previews.has(card.id)) host.patchExtension(card.id, "github", meta);
      const body = document.querySelector(`.card[data-id="${CSS.escape(card.id)}"] .card-body`);
      if (body) mount(card.id, body);
      refresh(card.id, view);
      focus(card.id);
    } finally { opening = false; }
  }
  function show(parent, trigger, view = {}) {
    const source = parent.extensions.github;
    try {
      const saved = new Map();
      for (const card of host.state.nodes.values()) {
        const meta = card.extensions?.github;
        if (card.parent_id === parent.id && meta?.preview && meta.repo === source.repo && meta.commit === source.commit) saved.set(meta.path, card.id);
      }
      panel = openGuide({ source, trigger, view, saved,
        visit: snippet => void open(parent, snippet, view).catch(onError),
        focus: id => { refresh(id, view); focus(id); },
        read: canWrite() ? (path, signal) => readFile(parent, path, signal) : null,
        onClose: () => { panel = null; } });
    } catch (error) { onError(error); }
  }
  const session = new AbortController();
  const refresh = sourceNavigation({ host, previews, focus, show, open, onError });
  const mount = createSourceReader({ host, previews, canWrite, serverFetch, open, signal: session.signal });
  host.mountSource = mount;
  for (const doc of document.querySelectorAll(".doc-content[data-node-id]")) mount(doc.getAttribute("data-node-id"), doc.parentElement);
  function click(event) {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.defaultPrevented) return;
    const link = event.target.closest?.("a[href]");
    const id = link?.closest(".doc-content[data-node-id]")?.dataset.nodeId;
    const parent = id && host.state.nodes.get(id);
    const source = parent?.extensions?.github;
    if (!Array.isArray(source?.snippets) || link.hostname !== "github.com" || link.protocol !== "https:") return;
    if (!/^[\w-]+\/[\w.-]+$/.test(source.repo) || /\/\.{1,2}$/.test(source.repo) || !/^[a-f0-9]{40}$/i.test(source.commit)) return;
    const visit = snippet => void open(parent, snippet, citationView(link)).catch(onError);
    if (source.guide && ["#return-zero-guide", "#sidelearn-guide"].includes(link.hash)
      && link.href === `https://github.com/${source.repo}/tree/${source.commit}${link.hash}`) {
      event.preventDefault();
      event.stopPropagation();
      show(parent, link);
      return;
    }
    const snippet = source.snippets.find(s => s?.href === link.href);
    if (!snippetPath(source, snippet)) return;
    event.preventDefault();
    event.stopPropagation();
    visit(snippet);
  }
  document.addEventListener("click", click, true);
  host.projectSources = async (context, signal) => {
    if (!canWrite()) return null;
    const query = projectQuery(context);
    if (!query) return null;
    const ids = [context.parent_id, ...context.ancestors.map(item => item.id).reverse()];
    const source = ids.map(id => host.state.nodes.get(id)?.extensions?.github).find(item => item?.commit);
    if (!source) return null;
    const { repo, commit } = source;
    const preferred = [source.path];
    if (Array.isArray(source.snippets)) {
      for (const item of source.snippets.slice(0, 12)) preferred.push(snippetPath(source, item));
    }
    try {
      const budget = AbortSignal.any([signal, session.signal, AbortSignal.timeout(6000)]);
      const repository = await openRepository({ repo, commit }, { serverFetch, signal: budget });
      const sources = await scanRevision(repository, query, preferred, budget);
      if (!canWrite()) return [];
      return numberedSources(sources);
    } catch (error) {
      signal.throwIfAborted();
      session.signal.throwIfAborted();
      // A failed supplemental read must not break a normal canvas question.
      return [];
    }
  };
  host.repositoryAnswer = async function* (provider, node, signal, reuse) {
    const source = host.state.nodes.get(node.parent_id)?.extensions?.github;
    const selection = node.origin.selected_text;
    const question = reuse ? `${node.origin.question.slice(0, 1500)}\n${provider.outputLanguage === "en" ? "Selected behavior" : "选中的功能"}：${selection.slice(0, 3000)}`
      : provider.outputLanguage === "en" ? `How is ${selection} implemented?` : selection + " 是怎么实现的？";
    const range = reuse && locationOf(source, source.href);
    const result = await studyRepository({ repo: source.repo, commit: source.commit, selection, question, reuse,
      preferred: source.path, range }, { provider, serverFetch, signal });
    if (signal.aborted || !host.isLivePending(node.id)) return;
    host.patchExtension(node.id, "github", result.source);
    yield { type: "title", title: /^#\s+(.+)$/m.exec(result.markdown)?.[1]?.slice(0, 80) || node.title };
    yield { type: "text", delta: result.markdown };
  };
  return () => {
    session.abort();
    host.mountSource = null;
    host.projectSources = null;
    host.repositoryAnswer = null;
    document.removeEventListener("click", click, true);
    panel?.close("programmatic", { restoreFocus: false });
  };
}

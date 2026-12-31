import { buttonMarkup } from "../../core/html/markup.js";
import { outputLanguage } from "../settings/settings.js";
import { createRevealer } from "./source-reveal.js";
import { readingSteps } from "./guide-panel.js";

// Keep navigation outside the Markdown. It must not shift selection anchors,
// enter exported snippets, or become part of the next model request.
export function sourceNavigation({ host, previews, focus, show, open, onError }) {
  const visits = new Map(), revealSource = createRevealer();
  let turn = 0;
  async function back(id, source, view) {
    const intent = ++turn;
    await focus(id);
    await revealSource(id, source, view, () => !host.disposed && turn === intent);
  }
  function mount(card, view = {}) {
    const id = card.dataset.id;
    const node = host.state.nodes.get(id) || previews.get(id);
    const parent = node && host.state.nodes.get(node.parent_id);
    const source = parent?.extensions?.github;
    if (!node?.extensions?.github?.path || !Array.isArray(source?.snippets)) return;
    if (!/^[\w-]+\/[\w.-]+$/.test(source.repo) || /\/\.{1,2}$/.test(source.repo) || !/^[a-f0-9]{40}$/i.test(source.commit)) return;
    card.querySelector(":scope > .repo-nav")?.remove();
    const en = outputLanguage() === "en";
    const { guide, snippets } = source;
    const href = node.extensions.github.href;
    const prior = visits.get(view.from) || (view.origin?.href === href ? view.origin : null);
    const origin = prior || (view.href === href ? view : { href });
    visits.set(id, { href: origin.href, citation: origin.citation });
    const matches = step => href && (snippets[step?.ref]?.href === href || snippets[step?.via]?.href === href);
    const route = guide ? readingSteps(guide, en) : [];
    const index = route.findIndex(matches);
    const nav = document.createElement("nav");
    nav.className = "repo-nav";
    nav.setAttribute("aria-label", en ? "Source navigation" : "源码导航");
    const action = (label, name, title = label) => buttonMarkup({ label, title, dataAttrs: { action: name } });
    const adjacent = (next, label, name) => route[next] ? action(label, name, route[next].label || route[next].name) : "";
    nav.innerHTML = action(en ? "Article" : "回讲解", "article") + (guide ? action(en ? "Guide" : "回导览", "guide") : "") +
      (view.from && view.from !== id ? action(view.call ? (en ? "Caller" : "回调用处") : (en ? "Excerpt" : "回片段"), "caller") : "") +
      (index < 0 ? "" : adjacent(index - 1, en ? "Prev" : "上一步", "prev") +
        `<span>${index + 1} / ${route.length}</span>` + adjacent(index + 1, en ? "Next" : "下一步", "next"));
    const topic = document.createElement("span");
    topic.className = "related-topic";
    topic.textContent = route[index]?.label || route[index]?.name || "";
    topic.title = topic.textContent;
    (nav.querySelector('[data-action="caller"]') || nav.children[1] || nav.children[0]).after(topic);
    nav.addEventListener("click", event => {
      const button = /** @type {Element} */ (event.target).closest("button");
      if (!button?.dataset.action || host.disposed) return;
      event.stopPropagation();
      const name = button.dataset.action;
      if (name === "article") return void back(parent.id, source, visits.get(id)).catch(onError);
      if (name === "caller") return void back(view.from, source, { call: view.call }).catch(onError);
      if (name === "guide") return show(parent, button, { ...view });
      const step = route[index + (name === "next" ? 1 : -1)];
      // Follow the route without losing which occurrence opened the journey.
      if (step) void open(parent, snippets[step.ref], {
        ...view, origin: view.origin || visits.get(id), from: null, call: null,
        citation: null, href: null, tab: guide.lessons.length > 1 ? 1 : 0,
      }).catch(onError);
    });
    card.querySelector(":scope > .card-body")?.before(nav);
  }
  function refresh(id, view) {
    const card = document.querySelector(`.card[data-id="${CSS.escape(id)}"]`);
    if (card) mount(card, view);
  }
  for (const card of document.querySelectorAll(".card[data-id]")) {
    try { mount(card); } catch (error) { onError(error); }
  }
  return refresh;
}

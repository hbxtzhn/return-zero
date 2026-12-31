import { buttonMarkup } from "../../core/html/markup.js";
import { mountFooter } from "../settings/footer.js";
import { outputLanguage } from "../settings/settings.js";

export function compareLabel(en) {
  return {
    label: en ? "AI compare" : "AI 对比",
    title: en ? "Send relevant excerpts from both cards to AI" : "将两张卡片的相关段落发给 AI",
  };
}

// Delay work until a reader reaches the end. One observer per document,
// without holding on to cards that were re-rendered or removed.
export function suggestionsFor({ current, load, find, navigate, compare, canCompare }) {
  const targets = new WeakMap();
  const observer = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) continue;
      observer.unobserve(target);
      const request = targets.get(target);
      if (!request || !target.isConnected) continue;
      const { id } = request;
      load().then(index => {
        if (targets.get(target) !== request || !target.isConnected || !current(id)) return;
        const seen = new Set();
        const hits = [];
        for (const hit of find(index, id, {})) {
          if (!hit.suggest || !hit.passage) continue;
          const key = hit.passage.normalize("NFKC").replace(/\s+/g, " ").trim();
          if (seen.has(key)) continue;
          seen.add(key);
          hits.push(hit);
          if (hits.length === 2) break;
        }
        if (!hits.length) return;
        const en = outputLanguage() === "en";
        target.className = "learn-next learn-known";
        target.innerHTML = `<strong>${en ? "From your library" : "以前学过"}</strong>`;
        for (const hit of hits) {
          const { entry, passage, page } = hit;
          const row = document.createElement("div");
          const label = entry.root ? entry.doc : `${entry.doc} › ${entry.title}`;
          row.innerHTML = buttonMarkup({ label, title: passage }) + (canCompare() ? buttonMarkup({ ...compareLabel(en), dataAttrs: { compare: true } }) : "");
          if (row.children[1]) {
            const button = row.children[1];
            const ai = document.createElement("span");
            ai.textContent = "AI";
            button.replaceChildren(ai, button.textContent.slice(ai.textContent.length));
            button.addEventListener("click", () => compare(id, hit, button, ""));
          }
          row.firstElementChild.addEventListener("click", () => navigate(entry.holeId, entry.nodeId, { passage, page }));
          target.append(row);
        }
      }).catch(() => {});
    }
  });
  return {
    mount(id, container) {
      mountFooter(container, "known", (target, enabled) => {
        if (enabled) {
          targets.set(target, { id });
          observer.observe(target);
        } else {
          observer.unobserve(target);
          targets.delete(target);
        }
      });
    },
    dispose: () => observer.disconnect(),
  };
}

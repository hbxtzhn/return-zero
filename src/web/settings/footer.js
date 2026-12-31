import { outputLanguage } from "./settings.js";

// These are display preferences, independent of typography and document data.
const keys = { known: "sl-show-known", next: "sl-show-next" };
const enabled = { known: true, next: true };
const updates = new WeakMap();
for (const kind of Object.keys(keys)) {
  try { enabled[kind] = localStorage.getItem(keys[kind]) !== "off"; } catch {}
}

// Card and reader bodies can be replaced independently. Keep callbacks only
// while their sections live, and update both surfaces without rebuilding prose.
export function mountFooter(container, kind, update) {
  const section = document.createElement("section");
  section.dataset.footer = kind;
  section.setAttribute("data-custom-copy", "");
  container.append(section);
  const sync = () => {
    section.hidden = !enabled[kind];
    section.replaceChildren();
    section.className = "";
    update(section, enabled[kind]);
  };
  updates.set(section, sync);
  sync();
  return section;
}

export function refreshFooters(kind = null) {
  const selector = kind ? `[data-footer="${kind}"]` : "[data-footer]";
  for (const section of document.querySelectorAll(selector)) updates.get(section)?.();
}

export function mountFooterSettings(host) {
  const en = outputLanguage() === "en";
  const group = document.createElement("section");
  group.className = "settings-sheet-section footer-settings";
  group.setAttribute("data-custom-copy", "");
  const rows = [["known", en ? "From your library" : "以前学过"], ["next", en ? "Explore next" : "继续探索"]];
  group.innerHTML = `<div class="settings-sheet-label">${en ? "End-of-article suggestions" : "文末推荐"}</div>` +
    rows.map(([kind, title]) => `<label class="settings-sheet-row" for="footer-${kind}">
      <span class="settings-sheet-label" id="footer-${kind}-title">${title}</span>
      <span class="switch"><input type="checkbox" role="switch" id="footer-${kind}" aria-labelledby="footer-${kind}-title"><span class="switch-track"></span></span>
    </label>`).join("");
  for (const [kind] of rows) {
    const input = /** @type {HTMLInputElement} */ (group.querySelector(`#footer-${kind}`));
    input.checked = enabled[kind];
    input.onchange = () => {
      enabled[kind] = input.checked;
      try { localStorage.setItem(keys[kind], input.checked ? "on" : "off"); } catch {}
      refreshFooters(kind);
    };
  }
  host.append(group);
}

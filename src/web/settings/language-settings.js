import { BUTTON_OPEN } from "../../core/html/markup.js";
import { outputLanguage, patchSettings, subscribeSettings } from "./settings.js";

export function mountLanguageSettings(host) {
  const choices = [["zh", "简体中文"], ["en", "English"]];
  const control = `<div class="settings-segmented" role="group" aria-labelledby="settings-language-label">${choices.map(([id, label]) =>
    `${BUTTON_OPEN} type="button" class="settings-segment" data-output-language="${id}">${label}</button>`).join("")}</div>`;
  const row = host.querySelector("#settings-language-row");
  if (!row) return () => {};
  row.querySelector(".settings-sheet-control").innerHTML = control;
  const buttons = host.querySelectorAll("[data-output-language]");
  function sync() {
    for (const button of buttons) {
      const active = button.dataset.outputLanguage === outputLanguage();
      button.setAttribute("aria-pressed", String(active));
      button.classList.toggle("selected", active);
    }
  }
  for (const button of buttons) button.addEventListener("click", () => {
    if (button.dataset.outputLanguage !== outputLanguage()) patchSettings({ output_language: button.dataset.outputLanguage });
  });
  sync();
  return subscribeSettings(sync);
}

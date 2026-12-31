import { BUTTON_OPEN } from "../../core/html/markup.js";
import { reflowKeepingPlace } from "../../ui/scroll-position.js";
import { importFont, removeFont, restoreFont } from "./local-fonts.js";
import { controls, faces, paragraphSpacing, presets } from "./reading-model.js";

const faceLabels = { oppo: "OPPO Sans Regular", book: "LXGW WenKai Screen", mi: "MiSans Light", print: "Zhuque Fangsong", round: "Chill Round Gothic", hand: "Yozai Medium" };
const vendors = {
  oppo: ["https://www.coloros.com/article/A00000074/", "Choose the official OPPO Sans 4.0 SC variable font. Files stay in this browser."],
  mi: ["https://hyperos.mi.com/font/zh/download/", "Choose MiSans-Light. You can add MiSans-Medium for headings. Files stay in this browser."],
};

function markup() {
  return `<div class="reading-row"><span class="settings-sheet-label">Typography</span>
    ${BUTTON_OPEN} type="button" class="settings-reset" data-style-reset>Restore defaults</button></div>
    <div class="reading-presets" role="group" aria-label="Reading presets">${Object.keys(presets).map((key, i) =>
      `${BUTTON_OPEN} type="button" class="settings-segment" data-style="${key}">${["Everyday", "Book", "Minimal reading"][i]}</button>`).join("")}</div>
    <div class="reading-sample md" lang="zh-CN"><h2>The first card on your canvas</h2><p>While reading about TCP, you select “slow start”.</p><p>Why does the sending rate increase gradually?</p></div>
    <label class="reading-row">Body font<select data-face>${Object.keys(faces).map(key => `<option value="${key}">${faceLabels[key]}</option>`).join("")}</select></label>
    <details class="reading-status"><summary>Font files and licenses</summary><span role="status"></span> <a target="_blank" rel="noreferrer"></a>
      ${BUTTON_OPEN} type="button" data-pick>Import local font</button>
      ${BUTTON_OPEN} type="button" data-clear hidden>Remove local copy</button>
      <input type="file" accept=".ttf,.otf,.woff,.woff2" hidden>
      <small hidden></small></details>
    ${Object.entries(controls).map(([key, [label, min, max, step]]) => `<label class="reading-slider">${label}<input type="range" min="${min}" max="${max}" step="${step}" data-control="${key}"><output></output></label>`).join("")}
    <label class="reading-row">Notes font<select data-notes><option value="hand">Yozai Medium</option><option value="body">Use body font</option></select></label>
    `;
}

export function mountPanel(slot, save) {
  // Capture the reading position before a change to spacing or family triggers
  // layout. A size-only update is already anchored by the shared canvas.
  function change(update, reset = false) {
    const scrollers = Array.from(document.querySelectorAll(".pane-scroll, .card-body")).filter(el => el.scrollTop);
    reflowKeepingPlace(scrollers, () => save(update, reset), { full: false });
  }
  slot.innerHTML = markup();
  const get = selector => slot.querySelector(selector);
  const picker = get('[type="file"]');
  const pick = get("[data-pick]");
  const clear = get("[data-clear]");
  const link = get("a");
  const status = get('[role="status"]');
  const hint = get(".reading-status small");
  const buttons = slot.querySelectorAll("[data-style]");
  const sliders = slot.querySelectorAll("[data-control]");
  let shown = "";
  let generation = 0;

  async function describe(face) {
    const id = ++generation;
    const vendor = vendors[face];
    clear.hidden = true;
    pick.hidden = hint.hidden = !vendor;
    status.textContent = "Loading font…";
    link.href = vendor ? vendor[0] : `./${face}-OFL.txt`;
    link.textContent = vendor ? "官方字体与许可" : "开源许可";
    if (vendor) {
      picker.multiple = face === "mi";
      hint.textContent = vendor[1];
    }
    let count = 0;
    if (vendor) {
      try {
        count = await restoreFont(face);
      } catch {}
    }
    if (id !== generation) return;
    if (count) {
      clear.hidden = false;
      status.textContent = face === "mi" && count === 1 ? "Light imported. Headings also use Light." : "Using the imported font.";
      return;
    }
    let available = false;
    try { available = (await document.fonts.load(`16px SL-${face}`, "画布")).length > 0; } catch {}
    if (id !== generation) return;
    status.textContent = available ? (vendor ? "Using the installed font." : "Font loaded.") :
      (vendor ? "Font not installed. Using the system font." : "Font unavailable. Using the system font.");
  }

  async function updateFile(remove) {
    const key = shown;
    generation++;
    pick.disabled = clear.disabled = true;
    status.textContent = remove ? "Removing…" : "Reading font…";
    try {
      if (remove) await removeFont(key);
      else await importFont(key, picker.files);
      if (shown === key) {
        shown = "";
        change({});
      }
    } catch (error) {
      if (shown === key) status.textContent = error instanceof Error ? error.message : "Cannot change the local font.";
    } finally {
      picker.value = "";
      pick.disabled = clear.disabled = false;
    }
  }
  pick.onclick = () => picker.click();
  picker.onchange = () => updateFile(false);
  clear.onclick = () => updateFile(true);
  get("[data-style-reset]").onclick = () => change({}, true);
  get("[data-face]").onchange = event => change({ face: event.target.value });
  get("[data-notes]").onchange = event => change({ notes: event.target.value });
  for (const button of buttons) button.onclick = () => change(presets[button.dataset.style]);
  for (const input of sliders) input.oninput = () => change({ [input.dataset.control]: input.valueAsNumber });

  return (style) => {
    for (const button of buttons) {
      const selected = Object.entries(presets[button.dataset.style]).every(([k, value]) => style[k] === value);
      button.setAttribute("aria-pressed", String(selected));
    }
    get(".reading-sample").style.fontSize = style.size + "px";
    get("[data-face]").value = style.face;
    get("[data-notes]").value = style.notes;
    const values = { ...style, ...paragraphSpacing(style, !document.body.classList.contains("mode-canvas")) };
    for (const input of sliders) {
      const key = input.dataset.control;
      input.value = values[key];
      input.nextElementSibling.value = values[key] + controls[key][4];
    }
    if (shown !== style.face) {
      shown = style.face;
      void describe(shown);
    }
  };
}

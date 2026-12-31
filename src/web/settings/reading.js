import { onPreferenceChange, readingScale, setReadingBasePx } from "../../ui/preferences.js";
import { controls, faces, paragraphSpacing, presets } from "./reading-model.js";

export { controls, faces, paragraphSpacing, presets } from "./reading-model.js";

const KEY = "rh-reading-style";

function normalize(raw) {
  const style = { ...presets.oppo, notes: "hand" };
  if (typeof raw?.face === "string" && Object.hasOwn(faces, raw.face)) style.face = raw.face;
  if (raw?.notes === "body") style.notes = "body";
  for (const [key, [, min, max, step]] of Object.entries(controls)) {
    if (!Number.isFinite(raw?.[key])) continue;
    const bounded = Math.max(Number(min), Math.min(Number(max), raw[key]));
    style[key] = Number((Math.round(bounded / Number(step)) * Number(step)).toFixed(2));
  }
  return style;
}

let current = normalize(null);
let restored = "";
function apply() {
  const { face, notes, size, spacing } = current;
  const { line, gap } = paragraphSpacing(current, false);
  const reader = paragraphSpacing(current, true);
  const root = document.documentElement;
  root.dataset.readingFace = face;
  root.dataset.readingNotes = notes;
  root.style.setProperty("--leading-doc", String(line));
  root.style.setProperty("--reading-gap", gap + "px");
  root.style.setProperty("--reading-measure", Math.min(720, size * 42) + "px");
  root.style.setProperty("--reader-line", String(reader.line));
  root.style.setProperty("--reader-gap", reader.gap + "px");
  root.style.setProperty("--reading-spacing", spacing + "px");
  setReadingBasePx(size);
  if (face === "oppo" || face === "mi") {
    try {
      if (restored !== face && localStorage.getItem("rh-font-" + face)) {
        restored = face;
        void import("./local-fonts.js").then(module => module.restoreFont(face)).then(count => {
          if (count && current.face === face) setReadingBasePx(current.size);
        }).catch(() => { restored = ""; });
      }
    } catch {}
  }
}

export function initReading() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || "null");
    current = normalize(saved);
    // Web typography replaces the old multiplier. Other hosts retain their own stepper.
    if (!saved?.absoluteSize && readingScale() !== 1) {
      current = normalize({ ...current, size: current.size * readingScale() });
      localStorage.setItem(KEY, JSON.stringify({ ...current, absoluteSize: true }));
    }
  } catch {}
  apply();
  // A late swap can move the mark anchoring a branch edge or a pinned copy.
  document.fonts?.addEventListener("loadingdone", (event) => {
    if (event.fontfaces.some(font => font.family.startsWith("SL-"))) setReadingBasePx(current.size);
  });
}

let cachedMountPanel = null;
let panelLoad = null;

function loadPanel(retry) {
  if (cachedMountPanel) return Promise.resolve(cachedMountPanel);
  if (!panelLoad || retry) {
    panelLoad = import(retry ? "./reading-panel.js?retry" : "./reading-panel.js").then(({ mountPanel }) => {
      cachedMountPanel = mountPanel;
      return mountPanel;
    });
  }
  return panelLoad;
}

export function mountReadingSettings(host, lifecycle = {}) {
  const slot = document.createElement("div");
  slot.className = "settings-sheet-section reading-settings";
  host.append(slot);
  let dispose = () => {};
  let cancelled = false;
  const mount = (mountPanel) => {
    if (cancelled) return;
    const sync = mountPanel(slot, (update, reset = false) => {
      current = normalize(reset ? null : { ...current, ...update });
      try { localStorage.setItem(KEY, JSON.stringify({ ...current, absoluteSize: true })); } catch {}
      apply();
    });
    const refresh = () => sync(current);
    dispose = onPreferenceChange(kind => { if (kind === "reading-scale") refresh(); });
    refresh();
    lifecycle.onReady?.();
  };
  const start = (retry = false) => {
    if (cachedMountPanel) {
      mount(cachedMountPanel);
      return;
    }
    lifecycle.onLoading?.();
    loadPanel(retry).then(mount).catch(() => {
      if (!cancelled) lifecycle.onError?.(start);
    });
  };
  start();
  return () => { cancelled = true; slot.remove(); dispose(); };
}

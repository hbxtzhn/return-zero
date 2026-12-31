import { buttonMarkup } from "../core/html/markup.js";
import { iconSvg } from "../core/html/icons.js";
import { escapeHtml } from "../core/utils.js";
import { fieldMarkup, wireField } from "../ui/primitives/field.js";
import { isSubmitEnter } from "../ui/input-intent.js";
import { pathnameForHole } from "./hole-id.js";

/*
 * /add — the phone capture page (server mode only). Paste a link, tap Save:
 * the same import the desktop composer runs (server fetch → Readability →
 * images as assets → the server's store), tagged 待学习 so it waits in
 * the desktop list's own group. Bookmarkable to a phone's home screen.
 */

export const CAPTURE_PATH = "/add";
import { outputLanguage } from "./settings/settings.js";

/** @param {string} pathname */
export function isCapturePath(pathname) {
  return /^\/add\/?$/.test(String(pathname || ""));
}

/**
 * @param {{
 *   session: any,
 *   store: any,
 *   loadRuntime: () => Promise<any>,
 * }} options
 */
export function mountCapturePage({ session, store, loadRuntime }) {
  document.title = "Save a link · Return Zero";
  document.body.classList.add("capture-app");
  document.body.innerHTML = `<main class="capture-page">
    <form class="composer-card capture-card" id="capture-card" novalidate aria-labelledby="capture-title">
      <header class="composer-start-head">
        <span class="composer-title-mark" aria-hidden="true">${iconSvg("link", { size: 18 })}</span>
        <h1 id="capture-title">Save a link</h1>
      </header>
      <div class="capture-body" id="capture-body"></div>
    </form>
    <a class="capture-home" href="/">${iconSvg("bunny", { size: 14 })}<span>Return Zero</span></a>
  </main>`;

  const form = /** @type {HTMLFormElement} */ (document.getElementById("capture-card"));
  const body = /** @type {HTMLElement} */ (document.getElementById("capture-body"));
  /** @type {(() => void) | null} */
  let submit = null;
  let busy = false;

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    submit?.();
  });

  function render() {
    if (session.unlocked) renderSave();
    else renderUnlock();
  }

  function renderUnlock() {
    body.innerHTML = `${fieldMarkup({
      id: "capture-key",
      type: "password",
      label: "Admin key",
      toggleId: "capture-key-toggle",
      toggleHtml: iconSvg("eye"),
      autocomplete: "current-password",
      autocapitalize: "off",
      autocorrect: "off",
      spellcheck: "false",
      enterkeyhint: "go",
      status: { id: "capture-status", className: "unlock-status", text: "" },
    })}
    <div class="unlock-foot">${buttonMarkup({ bare: true, id: "capture-unlock", className: "web-primary", label: "Unlock" })}</div>`;
    const { input } = wireField(body, { id: "capture-key", toggleId: "capture-key-toggle", renderToggle: (/** @type {boolean} */ visible) => iconSvg(visible ? "eye-off" : "eye") });
    const keyInput = /** @type {HTMLInputElement} */ (input);
    const status = /** @type {HTMLElement} */ (body.querySelector("#capture-status"));
    const button = /** @type {HTMLButtonElement} */ (body.querySelector("#capture-unlock"));
    submit = async () => {
      if (busy) return;
      busy = true;
      button.disabled = true;
      setStatus(status, "Checking…");
      const result = await session.unlock(keyInput.value);
      busy = false;
      button.disabled = false;
      if (!result.ok) {
        setStatus(status, result.message || "That key is not valid.", "error");
        keyInput.select();
        return;
      }
      render();
    };
    button.addEventListener("click", (event) => { event.preventDefault(); submit?.(); });
    keyInput.addEventListener("keydown", (event) => {
      if (!isSubmitEnter(event)) return;
      event.preventDefault();
      submit?.();
    });
    keyInput.focus();
  }

  function renderSave(initialUrl = sharedUrl()) {
    body.innerHTML = `${fieldMarkup({
      id: "capture-url",
      type: "url",
      label: "Link",
      value: initialUrl,
      placeholder: "https://",
      inputmode: "url",
      autocapitalize: "off",
      autocorrect: "off",
      spellcheck: "false",
      enterkeyhint: "go",
      status: { id: "capture-status", className: "unlock-status", text: "" },
    })}
    <div class="capture-result" id="capture-result" hidden></div>
    <div class="unlock-foot">${buttonMarkup({ bare: true, id: "capture-save", className: "web-primary", label: "Save" })}</div>`;
    wireField(body, { id: "capture-url" });
    const urlInput = /** @type {HTMLInputElement} */ (body.querySelector("#capture-url"));
    const status = /** @type {HTMLElement} */ (body.querySelector("#capture-status"));
    const result = /** @type {HTMLElement} */ (body.querySelector("#capture-result"));
    const button = /** @type {HTMLButtonElement} */ (body.querySelector("#capture-save"));
    submit = async () => {
      if (busy) return;
      const value = urlInput.value.trim();
      if (!value) {
        setStatus(status, "Paste a link first.", "error");
        urlInput.focus();
        return;
      }
      busy = true;
      button.disabled = true;
      urlInput.readOnly = true;
      result.hidden = true;
      setStatus(status, "Fetching the page…");
      try {
        const runtime = await loadRuntime();
        const { hole } = await runtime.openUrlToStoredHole({
          rawUrl: value,
          store,
          serverFetch: runtime.createServerFetch(() => session.authHeaders()),
          tags: [outputLanguage() === "en" ? "To learn" : "待学习"],
          onProgress: (/** @type {any} */ progress) => setStatus(status, progressCopy(progress)),
        });
        setStatus(status, "");
        const href = pathnameForHole(hole.hole_id);
        result.innerHTML = `<span class="capture-result-label">${iconSvg("check", { size: 14 })}Saved</span><a href="${escapeHtml(href)}" id="capture-open">${escapeHtml(hole.title || "Untitled")}</a>`;
        result.hidden = false;
        urlInput.value = "";
      } catch (error) {
        if (!session.unlocked) {
          render();
          return;
        }
        const message = error instanceof Error ? error.message : String(error);
        setStatus(status, message.includes("paste it into the box")
          ? "Could not fetch this page. Open Return Zero and paste the article into a new document."
          : message, "error");
      } finally {
        busy = false;
        button.disabled = false;
        urlInput.readOnly = false;
      }
    };
    button.addEventListener("click", (event) => { event.preventDefault(); submit?.(); });
    urlInput.addEventListener("keydown", (event) => {
      if (!isSubmitEnter(event)) return;
      event.preventDefault();
      submit?.();
    });
    if (!initialUrl) urlInput.focus();
  }

  session.subscribe(() => {
    const unlockedNow = !!body.querySelector("#capture-url");
    if (unlockedNow !== session.unlocked && !busy) render();
  });
  render();
}

/** A share target or bookmarklet can hand the link over as ?url=. */
function sharedUrl() {
  try {
    const params = new URLSearchParams(location.search);
    const value = params.get("url") || params.get("text") || "";
    return /^https?:\/\/\S+$/i.test(value.trim()) ? value.trim() : "";
  } catch {
    return "";
  }
}

/** @param {any} progress */
function progressCopy(progress) {
  if (progress.phase === "fetch") return "Fetching the page…";
  if (progress.phase === "extract") return "Reading the article…";
  if (progress.phase === "images") return `Saving images ${progress.index} of ${progress.total}…`;
  if (progress.phase === "page") return `Importing PDF page ${progress.index} of ${progress.total}…`;
  return "Saving…";
}

/** @param {HTMLElement} el @param {string} message @param {string} [tone] */
function setStatus(el, message, tone = "") {
  el.textContent = message;
  el.className = `unlock-status${tone ? ` ${tone}` : ""}`;
}

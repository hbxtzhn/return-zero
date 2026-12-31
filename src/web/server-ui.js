import { buttonMarkup, iconButtonMarkup } from "../core/html/markup.js";
import { iconSvg } from "../core/html/icons.js";
import { mountAdminForm } from "./admin-llm-form.js";
import { openDialog } from "../ui/primitives/dialog.js";
import { fieldMarkup, wireField } from "../ui/primitives/field.js";
import { isSubmitEnter } from "../ui/input-intent.js";

/*
 * Server-mode chrome: the lock button (last in the top-right toolbar group),
 * the unlock dialog, and the Server section in Settings. Built from the
 * existing composer-card dialog, password field, and settings-sheet rows.
 */

/** @param {any} session */
function lockLabel(session) {
  return session.unlocked ? "Lock editing" : "Unlock editing";
}

/**
 * @param {{ session: any, onLock: () => Promise<void> | void, onUnlocked: () => Promise<void> | void }} options
 */
export function installLockButton({ session, onLock, onUnlocked }) {
  const settings = document.getElementById("t-settings");
  if (session.localOnly || !settings || document.getElementById("t-lock")) return;
  settings.insertAdjacentHTML("afterend", iconButtonMarkup({ id: "t-lock", title: lockLabel(session), ariaLabel: lockLabel(session), svgIconHtml: iconSvg(session.unlocked ? "unlock" : "lock") }));
  const button = /** @type {HTMLButtonElement} */ (document.getElementById("t-lock"));
  const sync = () => {
    const label = lockLabel(session);
    button.title = label;
    button.setAttribute("aria-label", label);
    button.innerHTML = iconSvg(session.unlocked ? "unlock" : "lock");
    button.classList.toggle("lock-open", session.unlocked);
  };
  sync();
  session.subscribe(sync);
  button.addEventListener("click", async () => {
    if (session.unlocked) {
      await onLock();
      return;
    }
    openUnlockDialog({ session, trigger: button, onUnlocked });
  });
}

/**
 * Search for touch screens: the ⌘K palette has no keyboard to summon it on a
 * phone, so server mode adds its toolbar entry (shown on coarse/narrow screens).
 * @param {{ onSearch: () => void }} options
 */
export function installSearchButton({ onSearch }) {
  const anchor = document.getElementById("t-new");
  if (!anchor || document.getElementById("t-search")) return;
  anchor.insertAdjacentHTML("afterend", iconButtonMarkup({ id: "t-search", title: "Search · ⌘K", ariaLabel: "Search", svgIconHtml: iconSvg("search", { size: 16 }) }));
  document.getElementById("t-search")?.addEventListener("click", () => onSearch());
}

let unlockDialog = null;

/** @param {{ session: any, trigger?: HTMLElement | null, onUnlocked: () => Promise<void> | void }} options */
export function openUnlockDialog({ session, trigger = null, onUnlocked }) {
  if (unlockDialog) return;
  const overlay = document.createElement("div");
  overlay.id = "unlock-modal";
  overlay.className = "composer-modal unlock-modal";
  overlay.hidden = true;
  overlay.innerHTML = `<form class="composer-card unlock-card" id="unlock-card" tabindex="-1" novalidate>
      <header class="composer-start-head">
        <span class="composer-title-mark" aria-hidden="true">${iconSvg("lock", { size: 18 })}</span>
        <h1 id="unlock-title">Unlock editing</h1>
      </header>
      <p class="unlock-copy" id="unlock-copy">Enter the admin key to edit documents and ask the model.</p>
      ${fieldMarkup({
        id: "unlock-key",
        type: "password",
        label: "Admin key",
        toggleId: "unlock-key-toggle",
        toggleHtml: iconSvg("eye"),
        autocomplete: "current-password",
        autocapitalize: "off",
        autocorrect: "off",
        spellcheck: "false",
        enterkeyhint: "go",
        describedBy: "unlock-copy",
        status: { id: "unlock-status", className: "unlock-status", text: "" },
      })}
      <div class="unlock-foot">
        ${buttonMarkup({ bare: true, id: "unlock-cancel", className: "composer-ghost", label: "Cancel" })}
        ${buttonMarkup({ bare: true, id: "unlock-submit", className: "web-primary", label: "Unlock" })}
      </div>
    </form>`;
  document.body.append(overlay);
  const form = /** @type {HTMLFormElement} */ (overlay.querySelector("#unlock-card"));
  const { input } = wireField(form, {
    id: "unlock-key",
    toggleId: "unlock-key-toggle",
    renderToggle: (visible) => iconSvg(visible ? "eye-off" : "eye"),
  });
  const keyInput = /** @type {HTMLInputElement} */ (input);
  const status = /** @type {HTMLElement} */ (form.querySelector("#unlock-status"));
  const submit = /** @type {HTMLButtonElement} */ (form.querySelector("#unlock-submit"));
  let busy = false;

  const dialog = openDialog({
    backdrop: overlay,
    dialog: form,
    labelledby: "unlock-title",
    trigger,
    initialFocus: keyInput,
    closeOnBackdrop: true,
    onClose: () => {
      overlay.remove();
      unlockDialog = null;
    },
  });
  unlockDialog = dialog;

  const run = async () => {
    if (busy) return;
    busy = true;
    submit.disabled = true;
    status.textContent = "Checking…";
    status.className = "unlock-status";
    const result = await session.unlock(keyInput.value);
    busy = false;
    submit.disabled = false;
    if (!result.ok) {
      status.textContent = result.message || "That key is not valid.";
      status.className = "unlock-status error";
      keyInput.select();
      return;
    }
    dialog.close("programmatic");
    await onUnlocked();
  };
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void run();
  });
  submit.addEventListener("click", (event) => {
    event.preventDefault();
    void run();
  });
  keyInput.addEventListener("keydown", (event) => {
    if (!isSubmitEnter(event)) return;
    event.preventDefault();
    void run();
  });
  form.querySelector("#unlock-cancel")?.addEventListener("click", (event) => {
    event.preventDefault();
    dialog.close("programmatic");
  });
}

function mountPasswordSettings(root, session, localize) {
  const edit = root.querySelector("[data-server-lock]");
  edit.insertAdjacentHTML("afterend", buttonMarkup({ bare: true, id: "admin-password-edit", className: "settings-sheet-control composer-ghost", label: "Change admin password" }));
  const info = root.querySelector(".settings-sheet-sub");
  info.replaceChildren(edit);
  const trigger = root.querySelector("#admin-password-edit");
  const container = document.createElement("div");
  container.hidden = true;
  trigger.closest(".settings-sheet-row").after(container);
  function close() {
    for (const input of container.querySelectorAll("input")) input.value = "";
    container.replaceChildren();
    container.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
  }
  close();
  trigger.addEventListener("click", () => {
    if (!container.hidden) return close();
    const field = (id, label) => fieldMarkup({ id, label, type: "password", autocomplete: "new-password", toggleId: `${id}-toggle`, toggleHtml: iconSvg("eye") });
    container.innerHTML = `<form class="settings-section admin-llm-section" id="admin-password-form">
      <small class="settings-sheet-sub">Use 12–256 characters. Other devices will need to unlock again.</small>
      ${field("admin-password-new", "New password")}${field("admin-password-confirm", "Confirm password")}
      <div class="settings-action-row">${buttonMarkup({ bare: true, id: "admin-password-save", className: "web-primary", label: "Save password" })}${buttonMarkup({ bare: true, id: "admin-password-cancel", className: "composer-ghost", label: "Cancel" })}</div>
      <small class="key-status idle" role="status"></small></form>`;
    container.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    const form = container.querySelector("form");
    const [first, second] = ["admin-password-new", "admin-password-confirm"].map(id => wireField(form, {
      id, toggleId: `${id}-toggle`, renderToggle: shown => iconSvg(shown ? "eye-off" : "eye"),
    }).input);
    const status = form.querySelector('[role="status"]');
    const save = /** @type {HTMLButtonElement} */ (form.querySelector("#admin-password-save"));
    const cancel = /** @type {HTMLButtonElement} */ (form.querySelector("#admin-password-cancel"));
    save.type = "submit";
    cancel.addEventListener("click", () => { close(); trigger.focus(); });
    function error(message) {
      status.className = "key-status invalid visible";
      status.textContent = message;
      localize(status);
    }
    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (save.disabled) return;
      const value = first.value;
      if (value !== value.trim() || Array.from(value).length < 12 || value.length > 256) return error("Use 12–256 characters without spaces at either end.");
      if (value !== second.value) return error("Passwords do not match.");
      trigger.disabled = save.disabled = cancel.disabled = first.disabled = second.disabled = true;
      const ok = await session.changePassword(value).catch(() => false);
      if (!form.isConnected) return;
      trigger.disabled = save.disabled = cancel.disabled = first.disabled = second.disabled = false;
      if (!ok) return error("Could not change the password. Try again.");
      close();
      edit.textContent = "Password changed. This browser stays unlocked.";
      localize(info);
      trigger.focus();
    });
    localize(container);
    first.focus();
  });
  return close;
}

function unlockFromSettings() {
  document.getElementById("t-lock")?.click();
}

/** @param {{ session: any, localize?: (root: ParentNode) => void }} options */
export function serverSettingsSection({ session, localize = () => {} }) {
  return {
    id: "server", label: "Server", order: 9,
    /** @param {HTMLElement} host */
    mount(host) {
      let disposeAdmin;
      let disposePassword;
      let renderedUnlocked;
      function sync() {
        if (renderedUnlocked !== session.unlocked) {
          disposeAdmin?.();
          disposePassword?.();
          renderedUnlocked = session.unlocked;
          host.innerHTML = `<div class="settings-sheet-section server-settings">
            <div class="settings-sheet-row"><div class="settings-sheet-copy"><span class="settings-sheet-label">Editing</span><small class="settings-sheet-sub"></small></div><span class="settings-sheet-control server-settings-value" data-server-lock></span></div>
            ${session.unlocked ? `<div class="settings-sheet-row"><div class="settings-sheet-copy"><span class="settings-sheet-label">Model calls today</span><small class="settings-sheet-sub"></small></div><span class="settings-sheet-control server-settings-value" data-server-usage></span></div>` : buttonMarkup({ bare: true, className: "composer-ghost", label: "Unlock editing", dataAttrs: { settingsUnlock: true } })}
          </div>`;
          disposeAdmin = session.unlocked ? mountAdminForm(host.firstElementChild, session, localize) : null;
          host.querySelector("[data-server-lock]").textContent = session.localOnly ? "Local editing" : session.unlocked ? "Unlocked" : "Locked";
          host.querySelector("[data-settings-unlock]")?.addEventListener("click", unlockFromSettings);
          disposePassword = session.unlocked && !session.localOnly && session.changePassword ? mountPasswordSettings(host.firstElementChild, session, localize) : null;
          localize(host);
        }
        const usage = session.status?.usage;
        const count = host.querySelector("[data-server-usage]");
        if (!count) return;
        count.textContent = usage ? `${usage.used} / ${usage.limit}` : "—";
        count.parentElement.querySelector(".settings-sheet-sub").textContent = session.llmReady ? "Resets at midnight server time." : "Model calls are not configured on this server.";
        localize(count.parentElement);
      }
      sync();
      const unsubscribe = session.subscribe(sync);
      void session.refresh();
      return () => {
        unsubscribe();
        disposePassword?.();
        disposeAdmin?.();
      };
    },
  };
}

/**
 * @typedef {"site" | "byok"} ModelSource
 * @typedef {Promise<{ok: boolean, source: ModelSource, message?: string}>} ActionResult
 * @param {{ session: any, mountByokPane: (host: HTMLElement) => (void | (() => void)),
 *   actions: {getModelSource: () => ModelSource, setModelSource: (next: ModelSource) => ActionResult,
 *     clearCredentials: () => ActionResult, clearLocalAnswers: () => ActionResult},
 *   subscribeSource?: (listener: () => void) => () => void,
 *   localize?: (root: ParentNode) => void }} options
 */
export function serverModelSettingsSection({ session, mountByokPane, actions, subscribeSource, localize = () => {} }) {
  return {
    id: "model", label: "Model", order: 10,
    /** @param {HTMLElement} host */
    mount(host) {
      host.innerHTML = `<div class="settings-sheet-section server-model-settings" data-model-source-section>
        <div class="settings-sheet-row">
          <div class="settings-sheet-copy">
            <span class="settings-sheet-label" id="model-source-label">Model source</span>
          </div>
          <div class="settings-segmented" role="radiogroup" aria-labelledby="model-source-label">
            ${buttonMarkup({ bare: true, className: "settings-segment", label: "Site default model", dataAttrs: { modelSource: "site" } })}
            ${buttonMarkup({ bare: true, className: "settings-segment", label: "This browser's own model", dataAttrs: { modelSource: "byok" } })}
          </div>
        </div>
      </div>`;
      const section = host.firstElementChild;
      const header = section.firstElementChild;
      const group = header.querySelector('[role="radiogroup"]');
      const radios = Array.from(group.querySelectorAll("button"));
      let mountedMode;
      let disposeByok;
      let unlocked = session.unlocked;
      let busy = false;
      let epoch = 0;
      function update() {
        // Native disabled would drop focus before a pending source change can be refused.
        for (const radio of radios) radio.setAttribute("aria-disabled", String(busy));
        for (const button of section.querySelectorAll(":scope > .settings-section > .settings-action-row button")) {
          button.toggleAttribute("disabled", busy);
        }
        const notice = section.querySelector("[data-byok-notice] p");
        if (notice) {
          notice.textContent = session.localOnly ? "Keys stay in this browser." : session.unlocked
            ? "Saved answers are visible to visitors." : "Answers stay only in this browser.";
          section.querySelector("#byok-clear-local-answers").toggleAttribute("hidden", session.unlocked);
          localize(notice);
        }
        const site = section.querySelector("[data-site-model-status]");
        if (!site) return;
        site.querySelector(".settings-sheet-label").textContent = !session.unlocked ? "Read only" : session.llmReady ? "Site model ready" : "Site model not configured";
        site.querySelector("[data-settings-unlock]").toggleAttribute("hidden", session.unlocked);
        site.querySelector(".settings-sheet-sub").textContent = session.unlocked && session.llmReady ? session.status.model : "";
        localize(site);
      }
      function show(mode) {
        if (mountedMode === mode) return;
        disposeByok?.();
        disposeByok = null;
        mountedMode = mode;
        while (header.nextElementSibling) header.nextElementSibling.remove();
        for (const radio of radios) {
          const selected = radio.getAttribute("data-model-source") === mode;
          radio.tabIndex = selected ? 0 : -1;
          radio.setAttribute("role", "radio");
          radio.setAttribute("aria-checked", String(selected));
          radio.classList.toggle("selected", selected);
        }
        const siteBlock = mode === "site"
          ? `<div class="settings-section server-model-status" data-site-model-status>
              <div class="settings-sheet-row">
                <div class="settings-sheet-copy">
                  <span class="settings-sheet-label"></span>
                  <small class="settings-sheet-sub"></small>
                </div>
                ${buttonMarkup({ bare: true, className: "composer-ghost", label: "Unlock editing", dataAttrs: { settingsUnlock: true } })}
              </div>
              <small class="key-status idle" data-model-action-status role="status"></small>
            </div>`
          : `<div class="settings-section byok-notice" data-byok-notice>
              <p class="settings-sheet-sub"></p>
              <div class="settings-action-row">
                ${buttonMarkup({ bare: true, id: "byok-clear-credentials", className: "composer-ghost", label: "Clear credentials" })}
                ${buttonMarkup({ bare: true, id: "byok-clear-local-answers", className: "composer-ghost", label: "Clear local answers" })}
              </div>
              <small class="key-status idle" data-model-action-status role="status"></small>
            </div>
            <div id="byok-provider-host"></div>`;

        section.insertAdjacentHTML("beforeend", siteBlock);
        section.querySelector("[data-settings-unlock]")?.addEventListener("click", unlockFromSettings);
        section.querySelector("#byok-clear-credentials")?.addEventListener("click", () => void run("credentials"));
        section.querySelector("#byok-clear-local-answers")?.addEventListener("click", () => void run("answers"));
        if (mode === "byok") disposeByok = mountByokPane(/** @type {HTMLElement} */ (section.querySelector("#byok-provider-host"))) || null;
        update();
        localize(section);
      }
      function notify(text, ok) {
        const status = section.querySelector("[data-model-action-status]");
        status.textContent = text;
        status.className = text ? `key-status ${ok ? "valid" : "invalid"} visible` : "key-status idle";
        localize(status);
      }
      async function run(action) {
        if (busy || action === mountedMode) return;
        const id = ++epoch;
        busy = true;
        notify("", true);
        update();
        const credentials = action === "credentials";
        const answers = action === "answers";
        const fallback = credentials ? "Could not clear credentials." : answers ? "Could not clear local answers." : "Could not change model source.";
        try {
          const result = await (credentials ? actions.clearCredentials() : answers ? actions.clearLocalAnswers() : actions.setModelSource(action));
          if (epoch !== id) return;
          show(result.source);
          const success = credentials ? "Browser credentials cleared." : answers ? "Local answers cleared." : "";
          notify(result.message || (result.ok ? success : fallback), result.ok);
        } catch {
          if (id === epoch) notify(fallback, false);
        } finally {
          if (id === epoch) {
            busy = false;
            update();
            if (!credentials && !answers && group.contains(document.activeElement)) {
              radios.find(radio => radio.tabIndex === 0)?.focus({ preventScroll: true });
            }
          }
        }
      }
      for (const [index, radio] of radios.entries()) {
        radio.addEventListener("click", () => void run(radio.dataset.modelSource));
        radio.addEventListener("keydown", event => {
          if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
          let next;
          if (event.key === "Home") next = 0;
          else if (event.key === "End") next = radios.length - 1;
          else if (event.key === "ArrowLeft" || event.key === "ArrowUp") next = (index + radios.length - 1) % radios.length;
          else if (event.key === "ArrowRight" || event.key === "ArrowDown") next = (index + 1) % radios.length;
          else return;
          event.preventDefault();
          void run(radios[next].dataset.modelSource);
        });
      }
      const sync = () => show(actions.getModelSource());
      sync();
      const unsubscribeSource = subscribeSource?.(sync);
      const unsubscribe = session.subscribe(() => {
        if (unlocked !== session.unlocked) {
          unlocked = session.unlocked;
          epoch++;
          busy = false;
          notify("", true);
        }
        update();
      });
      return () => {
        epoch++;
        unsubscribe();
        unsubscribeSource?.();
        disposeByok?.();
      };
    },
  };
}

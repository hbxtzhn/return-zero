import { providerFor, settingsForProvider } from "../provider/provider-registry.js";
import { loadSettings, saveSettings } from "./settings.js";
import { getApiKey } from "./credential-store.js";
import { setKeyStatus, validateKeyForPreset } from "./key-validation.js";
import { getGenerationSetupStatus, markGenerationSetupComplete } from "./setup-readiness.js";
import { loadModelCatalog, searchModels, formatModelPrice, SUGGESTED_MODEL_IDS, RECOMMENDED_MODEL_ID } from "../provider/model-catalog.js";
import { addressSpaceOf, fetchOpenAICompatibleModels, isHttpUrl } from "../provider/model-endpoint.js";
import { PDF_TRANSCRIPTION_HELP } from "../provider/pdf-transcription.js";
import { escapeHtml } from "../../core/utils.js";
import { closeSettingsSheet, openSettingsSheet } from "../../ui/settings-sheet.js";
import { fieldMarkup, wireField } from "../../ui/primitives/field.js";
import { comboboxMarkup, wireCombobox } from "../../ui/primitives/combobox.js";
import { isCommandEnter } from "../../ui/input-intent.js";
import { iconSvg } from "../../core/html/icons.js";

const OPENROUTER_KEYS_URL = "https://openrouter.ai/keys";
/* One line under the endpoint field: what to type, replaced by what happened. */
const ENDPOINT_HINT = "";
const chevron = iconSvg("chevron");
const infoIcon = iconSvg("info");
const searchIcon = iconSvg("search", { size: 13 });

const PROVIDER_ROWS = Object.freeze([
  Object.freeze({ id: "openrouter", preset: "openrouter", label: "OpenRouter", detail: "Hundreds of models · your API key" }),
  Object.freeze({ id: "custom_endpoint", preset: "custom_endpoint", label: "Custom endpoint", detail: "Any OpenAI-compatible server" }),
]);

function providerRowMarkup(row, selected) {
  return `<div class="provider-item${selected ? " selected" : ""}" data-provider-item="${row.id}"><${BUTTON_TAG} type="button" class="provider-row" role="radio" data-provider="${row.id}" aria-checked="${selected}" tabindex="${selected ? 0 : -1}"><span class="provider-dot" aria-hidden="true"></span><span class="provider-copy"><strong>${escapeHtml(row.label)}</strong><small>${escapeHtml(row.detail)}</small></span><span class="provider-chip" data-provider-chip hidden></span></button><div class="provider-body"><div class="provider-body-slot"></div></div></div>`;
}

function eyeSvg(open) {
  return iconSvg(open ? "eye-off" : "eye");
}

/** @param {{trigger?: HTMLElement | null, onSettingsChange?: () => void, server?: boolean}} [options] */
export function createModelSettings({
  trigger: defaultTrigger,
  onSettingsChange = () => {}, server = false,
} = {}) {
  let activeTrigger = defaultTrigger;
  let surface = null;
  let modelCatalogCache = null;
  /** @type {AbortController | null} */
  let keyCheck = null;
  /** @type {ReturnType<typeof setTimeout> | 0} */
  let keyTimer = 0;
  let purpose = "settings";
  let readyCallback = null;
  let recoveryStatus = "";
  let endpointModels = null;
  let endpointDiscovery = "idle";
  let endpointDiscoveryMessage = "";
  let endpointDiscoveryToken = 0;
  let conditionalComboboxes = [];
  let openrouterKeyValid = false;
  let lastKeyCommit = { value: null, result: false };

  function applyPatch(patch) {
    const current = loadSettings();
    const merged = { ...current, ...patch };
    const changedProvider = providerFor(merged.preset).id !== providerFor(current.preset).id;
    const apiKey = Object.prototype.hasOwnProperty.call(patch, "api_key") ? patch.api_key : getApiKey(changedProvider ? merged : current);
    saveSettings({ ...merged, api_key: apiKey });
    onSettingsChange();
  }

  function loadCatalog() {
    return loadModelCatalog().then((models) => (modelCatalogCache = models));
  }

  function transcriptionHelpMarkup() {
    return `<span class="settings-label-with-info"><span class="settings-label" id="transcribe-model-label">PDF transcription</span><span class="settings-info"><${BUTTON_TAG} class="settings-info-trigger" type="button" aria-label="About PDF transcription" aria-describedby="transcribe-model-help">${infoIcon}</button><span class="settings-info-tooltip" id="transcribe-model-help" role="tooltip">${escapeHtml(PDF_TRANSCRIPTION_HELP)}</span></span></span>`;
  }

  /*
   * These fields commit on blur, so the one holding focus is the only place text can exist
   * that settings has not seen yet — a key is 350ms of debounce away from being saved. A
   * repaint renders saved settings, and the endpoint's verdict on a keyless probe routinely
   * arrives mid-word, so without carrying that text across the repaint it gets painted over
   * with the saved value and silently discarded.
   */
  function textBeingTyped(host) {
    const el = document.activeElement instanceof HTMLInputElement ? document.activeElement : null;
    if (!el || el.tagName !== "INPUT" || el.type === "checkbox" || !host.contains(el)) return null;
    return { id: el.id, value: el.value, start: el.selectionStart, end: el.selectionEnd };
  }

  function restoreTextBeingTyped(host, typed) {
    const el = typed?.id ? host.querySelector(`#${typed.id}`) : null;
    if (!el) return;
    el.value = typed.value;
    el.focus({ preventScroll: true });
    if (typed.start !== null) el.setSelectionRange(typed.start, typed.end);
  }

  function disposeConditionalComboboxes() {
    for (const controller of conditionalComboboxes.splice(0)) controller.close({ restoreFocus: false });
  }

  function setConditionalHtml(host, html) {
    disposeConditionalComboboxes();
    host.innerHTML = html;
  }

  function renderConditionalSections() {
    if (!surface) return;
    mountConditionalHost();
    updateProviderRows();
    const host = surface.querySelector("#settings-conditional-sections");
    if (!host) return;
    const settings = loadSettings();
    const preset = providerFor(settings.preset);
    surface.querySelector("#settings-panel").dataset.preset = preset.id;
    const currentModel = settings.model || preset.model;
    const transcribeModel = settings.transcribe_model || preset.transcribe_model || currentModel;
    const transcribeLabel = transcribeModel || "Choose a model";
    const endpointReady = preset.id !== "custom_endpoint" || endpointConnected(settings);
    const modelSection = preset.model_source === "catalog"
      ? `<div class="settings-section model-section"><div class="settings-row"><span class="settings-label" id="model-select-label">Model</span>${comboboxMarkup({ id: "model-select", valueId: "model-select-name", labelledBy: "model-select-label", value: currentModel, label: modelCatalogCache?.find(model => model.id === currentModel)?.name || currentModel, title: currentModel, iconHtml: chevron })}</div></div>`
      : `<div class="settings-section model-section local-model-section"><div class="settings-row"><span class="settings-label" id="endpoint-model-label">Model</span>${comboboxMarkup({ id: "endpoint-model", labelledBy: "endpoint-model-label", value: currentModel, label: currentModel || "Choose a model", title: currentModel, iconHtml: chevron })}</div></div>`;
    const keySection = preset.requires_key || preset.allows_key ? `<div class="settings-section key-section">${fieldMarkup({ id: "api-key", type: "password", label: preset.key_label || `${preset.label} key`, value: "", placeholder: apiKeyPlaceholder(settings.preset), autocomplete: "off", autocapitalize: "none", autocorrect: "off", inputmode: "text", enterkeyhint: "done", spellcheck: "false", toggleId: "api-key-toggle", toggleHtml: eyeSvg(false), labelAfterHtml: preset.id === "openrouter" ? `<a class="key-get" href="${OPENROUTER_KEYS_URL}" target="_blank" rel="noreferrer">Get a key →</a>` : "", status: { id: "api-key-status", className: "key-status idle visible", text: keyIdleWhisper(preset) } })}<label class="settings-row remember-row" for="session-only"><span class="switch-copy"><strong>Remember on this device</strong></span><span class="switch"><input id="session-only" type="checkbox" role="switch" ${settings.session_only === false ? "checked" : ""}><span class="switch-track" aria-hidden="true"></span></span></label></div>` : "";
    const endpointSection = preset.id === "custom_endpoint"
        ? `<div class="settings-section endpoint-section">${fieldMarkup({ id: "provider-base", label: "Endpoint", value: settings.base_url || "", placeholder: "https://api.example.com/v1", autocomplete: "off", autocapitalize: "none", autocorrect: "off", inputmode: "url", enterkeyhint: "done", spellcheck: "false", status: { id: "endpoint-status", className: `key-status ${endpointStatusTone()} visible`, text: endpointStatusCopy() || ENDPOINT_HINT } })}</div>`
        : "";
    const transcriptionSection = purpose === "setup"
      ? ""
      : `<div class="settings-section model-section transcription-model-section"><div class="settings-row">${transcriptionHelpMarkup()}${comboboxMarkup({ id: "transcribe-model", labelledBy: "transcribe-model-label", value: transcribeModel, label: transcribeLabel, title: transcribeModel, iconHtml: chevron })}</div></div>`;
    const typed = textBeingTyped(host);
    setConditionalHtml(host, `${recoveryStatus ? `<div class="settings-section settings-recovery" role="status">${escapeHtml(recoveryStatus)}</div>` : ""}
      ${preset.id === "custom_endpoint" ? `${endpointSection}${keySection}${modelSection}` : `${modelSection}${keySection}${endpointSection}`}
      ${transcriptionSection}
      ${!server && (purpose !== "settings" || !getGenerationSetupStatus(settings).ready) ? `<div class="settings-section settings-complete-section"><${BUTTON_TAG} id="complete-model-setup" class="web-primary" type="button"${endpointReady ? "" : " disabled"}>Finish setup</button></div>` : ""}`);
    // Secrets belong to the live control only, never the markup or defaultValue.
    const input = host.querySelector("#api-key");
    if (input) input.value = getApiKey(settings);
    restoreTextBeingTyped(host, typed);
    wireConditionalSections(host);
  }

  function wireConditionalSections(host) {
    wireModelComboboxes(host);
    wireField(host, { id: "provider-base" });
    wireField(host, { id: "api-key", toggleId: "api-key-toggle", renderToggle: eyeSvg });
    const keyInput = host.querySelector("#api-key");
    if (keyInput) {
      const schedule = delay => {
        cancelKeyCheck();
        keyTimer = setTimeout(() => commitSettingsKey(), delay);
      };
      keyInput.addEventListener("input", event => schedule(event.inputType === "insertFromPaste" ? 0 : 350));
      keyInput.addEventListener("paste", () => schedule(0));
      keyInput.addEventListener("blur", () => { if (surface?.contains(keyInput)) void commitSettingsKey(); });
      keyInput.addEventListener("keydown", (event) => {
        if (!isCommandEnter(event)) return;
        event.preventDefault();
        void commitSettingsKey({ required: true }).then((valid) => { if (valid) keyInput.blur(); });
      });
      host.querySelector("#session-only")?.addEventListener("change", (event) => applyPatch({ session_only: !event.target.checked }));
    }
    host.querySelector("#provider-base")?.addEventListener("change", (event) => {
      applyPatch({ base_url: event.target.value.trim() });
      if (providerFor(loadSettings().preset).id === "custom_endpoint") void runEndpointDiscovery();
    });
    host.querySelector("#complete-model-setup")?.addEventListener("click", () => void completeSetup());
  }

  function selectedRowId(settings = loadSettings()) {
    const presetId = providerFor(settings.preset).id;
    return presetId;
  }

  /*
   * One conditional host, moved into the selected row's body. Every section
   * renderer keeps writing to #settings-conditional-sections; the list only
   * decides where that host lives.
   */
  function mountConditionalHost() {
    const host = surface?.querySelector("#settings-conditional-sections");
    const slot = surface?.querySelector(`[data-provider-item="${selectedRowId()}"] .provider-body-slot`);
    if (host && slot && host.parentElement !== slot) slot.append(host);
  }

  function rowStatus(rowId, settings) {
    const presetId = providerFor(settings.preset).id;
    if (rowId === "openrouter") return openrouterKeyValid ? { text: "Connected", tone: "ok" } : null;
    if (rowId === "custom_endpoint") {
      if (presetId !== "custom_endpoint") return null;
      if (endpointDiscovery === "success" || endpointDiscovery === "empty") return { text: "Connected", tone: "ok" };
      return null;
    }
    return null;
  }

  function updateProviderRows() {
    if (!surface) return;
    const settings = loadSettings();
    const activeRow = selectedRowId(settings);
    surface.querySelectorAll("[data-provider-item]").forEach((item) => {
      const rowId = item.dataset.providerItem;
      const selected = rowId === activeRow;
      item.classList.toggle("selected", selected);
      const radio = item.querySelector(".provider-row");
      radio.setAttribute("aria-checked", selected ? "true" : "false");
      radio.tabIndex = selected ? 0 : -1;
      const chip = item.querySelector("[data-provider-chip]");
      const status = rowStatus(rowId, settings);
      chip.hidden = !status;
      chip.textContent = status?.text || "";
      chip.classList.toggle("ok", status?.tone === "ok");
      chip.classList.toggle("warn", status?.tone === "warn");
    });
  }

  function selectRow(rowId) {
    const row = PROVIDER_ROWS.find((entry) => entry.id === rowId);
    if (!row) return;
    const settings = loadSettings();
    if (row.preset !== providerFor(settings.preset).id) {
      switchProvider(row.preset);
      return;
    }
  }

  function switchProvider(id) {
    const current = loadSettings();
    if (!id || id === providerFor(current.preset).id) return;
    resetKeyInput();
    saveSettings({ ...current, api_key: getApiKey(current) });
    applyPatch(settingsForProvider(id, current));
    recoveryStatus = "";
    endpointModels = null; endpointDiscovery = "idle"; endpointDiscoveryMessage = "";
    renderConditionalSections();
    if (id === "custom_endpoint") void runEndpointDiscovery();
  }

  function wireProviderControl() {
    const list = surface.querySelector(".provider-list");
    const rows = [...list.querySelectorAll(".provider-row")];
    rows.forEach((button) => button.addEventListener("click", () => selectRow(button.dataset.provider)));
    list.addEventListener("keydown", (event) => {
      const index = rows.indexOf(document.activeElement);
      if (index < 0) return;
      let next = -1;
      if (event.key === "ArrowDown" || event.key === "ArrowRight") next = (index + 1) % rows.length;
      else if (event.key === "ArrowUp" || event.key === "ArrowLeft") next = (index - 1 + rows.length) % rows.length;
      else if (event.key === "Home") next = 0;
      else if (event.key === "End") next = rows.length - 1;
      if (next < 0) return;
      event.preventDefault();
      selectRow(rows[next].dataset.provider);
      rows[next].focus({ preventScroll: true });
    });
  }

  function endpointConnected(settings) {
    return isHttpUrl(settings.base_url) && !!String(settings.model || "").trim()
      && (endpointDiscovery === "success" || endpointDiscovery === "empty");
  }

  function endpointStatusTone() {
    if (endpointDiscovery === "loading") return "busy";
    if (endpointDiscovery === "success" || endpointDiscovery === "empty") return "valid";
    if (endpointDiscovery === "error") return "invalid";
    return "idle";
  }

  function endpointStatusCopy() {
    if (!String(loadSettings().base_url || "").trim()) return "";
    if (endpointDiscovery === "loading") return "Connecting…";
    if (endpointDiscovery === "success") {
      const count = endpointModels?.length || 0;
      return `Connected · ${count} model${count === 1 ? "" : "s"}`;
    }
    if (endpointDiscovery === "empty") return "Connected · no models listed";
    if (endpointDiscovery === "error") return endpointDiscoveryMessage;
    return "";
  }

  function endpointErrorCopy(error, baseUrl, hasKey) {
    if (error?.code === "invalid_url") return error.message;
    const status = Number(error?.status) || 0;
    if (status === 401 || status === 403) return hasKey ? "This endpoint rejected the key." : "This endpoint needs an API key.";
    if (status) return `Endpoint returned HTTP ${status}.`;
    // A blocked local-network prompt fails exactly like an unreachable host, so the one
    // line has to name the cause the user can actually act on first.
    if (addressSpaceOf(baseUrl) === "local") {
      return `Couldn't reach ${endpointHost(baseUrl)}. Allow local network access if your browser asked, and check that the server accepts requests from this page.`;
    }
    return `Couldn't reach ${endpointHost(baseUrl)}. Check the URL, and that the server allows requests from this page.`;
  }

  function endpointHost(baseUrl) {
    try { return new URL(String(baseUrl || "").trim()).host; } catch { return "that endpoint"; }
  }

  async function runEndpointDiscovery() {
    const settings = loadSettings();
    if (providerFor(settings.preset).id !== "custom_endpoint") return;
    const token = ++endpointDiscoveryToken;
    const baseUrl = String(settings.base_url || "").trim();
    if (!baseUrl) {
      endpointModels = null; endpointDiscovery = "idle"; endpointDiscoveryMessage = "";
      renderConditionalSections();
      return;
    }
    const apiKey = getApiKey(settings);
    endpointDiscovery = "loading"; endpointDiscoveryMessage = ""; renderConditionalSections();
    try {
      const models = await fetchOpenAICompatibleModels(baseUrl, { apiKey });
      if (token !== endpointDiscoveryToken) return;
      endpointModels = models;
      endpointDiscovery = models.length ? "success" : "empty";
      if (models.length) {
        const current = loadSettings();
        const patch = {};
        if (!current.model) patch.model = models[0].id;
        // Nothing here can tell which model sees images, so transcription follows the chat
        // model instead of silently switching itself off.
        if (!String(current.transcribe_model || "").trim()) patch.transcribe_model = patch.model || current.model || models[0].id;
        if (Object.keys(patch).length) applyPatch(patch);
      }
    } catch (error) {
      if (token !== endpointDiscoveryToken) return;
      endpointModels = null; endpointDiscovery = "error";
      endpointDiscoveryMessage = endpointErrorCopy(error, baseUrl, !!apiKey);
      renderConditionalSections();
      if (!apiKey && (error?.status === 401 || error?.status === 403)) surface?.querySelector("#api-key")?.focus({ preventScroll: true });
      return;
    }
    renderConditionalSections();
  }

  async function completeSetup() {
    const settings = loadSettings(); const preset = providerFor(settings.preset);
    if (!settings.model) return;
    if (preset.requires_key) {
      const ok = await commitSettingsKey({ required: true });
      if (!ok) return;
    } else if (preset.id === "custom_endpoint") {
      if (surface?.querySelector("#api-key")?.value.trim()) await commitSettingsKey();
      if (!endpointConnected(loadSettings())) return;
    }
    markGenerationSetupComplete();
    onSettingsChange();
    const callback = readyCallback; readyCallback = null;
    close();
    await callback?.();
  }

  /** @param {any} model @param {{current?: string, recommended?: boolean, group?: string, itemIndex?: number}} [options] */
  function renderCatalogModelRow(model, { current = "", recommended = false, group = "", itemIndex = -1 } = {}) {
    const selected = model.id === current;
    return `${group ? `<div class="model-group-label">${escapeHtml(group)}</div>` : ""}<${BUTTON_TAG} type="button" class="model-option${selected ? " selected" : ""}" role="option" aria-selected="${selected}" data-value="${escapeHtml(model.id)}" data-label="${escapeHtml(model.name)}" data-item-index="${itemIndex}" title="${escapeHtml(model.id)}"><span class="model-check" aria-hidden="true">${selected ? "✓" : ""}</span><span class="model-option-name">${escapeHtml(model.name)}</span>${recommended ? `<span class="model-chip">Recommended</span>` : ""}<span class="model-option-price">${escapeHtml(formatModelPrice(model))}</span></button>`;
  }

  function renderExactModelRow(query) {
    return `<${BUTTON_TAG} type="button" class="model-option model-use-custom" role="option" aria-selected="false" data-value="${escapeHtml(query)}" data-label="${escapeHtml(query)}" data-free-text="true" title="${escapeHtml(query)}"><span class="model-check" aria-hidden="true"></span><span class="model-option-name">Use “${escapeHtml(query)}”</span><span class="model-option-price">as-is</span></button>`;
  }

  function modelNote(kind, content) {
    return `<div class="model-note combobox-${kind}">${content}</div>`;
  }

  function modelComboboxOptions({
    id,
    valueId = "",
    labelledBy,
    placeholder,
    load,
    current,
    loading,
    empty,
    error,
    onChange,
    filter = (models, query) => searchModels(models, query).map((model, itemIndex) => ({ model, itemIndex })),
    renderOption = null,
    catalog = false,
    allowExact = false,
    escapeHint = false
  }) {
    return {
      id,
      ...(valueId ? { valueId } : {}),
      labelledBy,
      placeholder,
      surfaceClassName: `combobox-surface ${catalog ? "model-combobox-surface" : "local-model-combobox-surface"} popover-surface`,
      listClassName: "combobox-list model-list",
      searchIconHtml: searchIcon,
      ...(escapeHint ? { searchAfterHtml: "<kbd>esc</kbd>" } : {}),
      ...(allowExact ? { freeText: renderExactModelRow } : {}),
      source: {
        load,
        filter,
        renderOption: renderOption || ((entry) => renderCatalogModelRow(entry.model, { current: current(), ...entry })),
        loading: () => modelNote("loading", loading),
        empty: (query) => modelNote("empty", typeof empty === "function" ? empty(query) : empty),
        error: (retry) => modelNote("error", `${error} ${retry}`)
      },
      onChange
    };
  }

  async function loadEndpointModels() {
    if (endpointModels) return endpointModels;
    const settings = loadSettings();
    return fetchOpenAICompatibleModels(settings.base_url, { apiKey: getApiKey(settings) });
  }

  function wireModelComboboxes(root) {
    const wire = (options) => {
      const controller = wireCombobox(root, options);
      conditionalComboboxes.push(controller);
      return controller;
    };
    const commit = (id) => {
      if (!id) return;
      applyPatch({ model: id });
      // Static hosts require an explicit confirmation for a new model fingerprint.
      if (!server && purpose === "settings") {
        renderConditionalSections();
        surface.querySelector("#endpoint-model, #model-select")?.focus({ preventScroll: true });
      }
    };
    const commitTranscription = (id) => {
      if (!id) return;
      applyPatch({ transcribe_model: id });
    };
    wire(modelComboboxOptions({
      id: "model-select",
      valueId: "model-select-name",
      labelledBy: "model-select-label",
      placeholder: "Search every model on OpenRouter…",
      load: loadCatalog,
      filter: (models, query) => query ? searchModels(models, query).map((model, index) => ({ model, itemIndex: index })) : [...SUGGESTED_MODEL_IDS.map((id) => models.find((model) => model.id === id)).filter(Boolean).map((model, index) => ({ model, itemIndex: models.indexOf(model), group: index === 0 ? "Suggested" : "", recommended: model.id === RECOMMENDED_MODEL_ID })), ...models.map((model, index) => ({ model, itemIndex: index, group: index === 0 ? "All models" : "" }))],
      current: () => loadSettings().model,
      loading: "Loading models…",
      empty: (query) => query ? "No matching models." : "OpenRouter returned no models.",
      error: "Couldn't reach OpenRouter for the model list.",
      onChange: commit,
      catalog: true,
      allowExact: true,
      escapeHint: true
    }));
    const preset = providerFor(loadSettings().preset);
    if (preset.id === "custom_endpoint") {
      wire(modelComboboxOptions({
        id: "transcribe-model", labelledBy: "transcribe-model-label", placeholder: "Choose a PDF transcription model…",
        load: loadEndpointModels, current: () => loadSettings().transcribe_model,
        loading: "Loading models…", empty: (query) => query ? "No matching models." : "This endpoint listed no models.",
        error: "Couldn't load models from this endpoint.", onChange: commitTranscription, allowExact: true
      }));
    } else {
      wire(modelComboboxOptions({
        id: "transcribe-model", labelledBy: "transcribe-model-label", placeholder: "Choose a PDF transcription model…",
        load: loadCatalog,
        current: () => loadSettings().transcribe_model,
        loading: "Loading models…", empty: "No matching models.", error: "Couldn't load models.",
        onChange: commitTranscription, catalog: true, allowExact: true
      }));
    }
    if (root.querySelector("#endpoint-model")) {
      wire(modelComboboxOptions({
        id: "endpoint-model", labelledBy: "endpoint-model-label", placeholder: "Search models on this endpoint…",
        load: loadEndpointModels, current: () => loadSettings().model,
        loading: "Loading models…", empty: (query) => query ? "No matching models." : "This endpoint listed no models.",
        error: "Couldn't load models from this endpoint.", onChange: commit, allowExact: true, escapeHint: true
      }));
    }
  }

  function cancelKeyCheck() {
    clearTimeout(keyTimer);
    keyTimer = 0;
    keyCheck?.abort();
    keyCheck = null;
  }

  function resetKeyInput() {
    cancelKeyCheck();
    endpointDiscoveryToken += 1;
    lastKeyCommit = { value: null, result: false };
    openrouterKeyValid = false;
    for (const input of surface?.querySelectorAll("#api-key") || []) input.value = "";
  }

  function clearSensitiveInputs() {
    resetKeyInput();
    endpointModels = null;
    endpointDiscovery = "idle";
    endpointDiscoveryMessage = "";
    if (!surface) return;
    const preset = providerFor(loadSettings().preset);
    setKeyStatus(surface.querySelector("#api-key-status"), keyIdleWhisper(preset), "idle");
    setKeyStatus(surface.querySelector("#endpoint-status"), ENDPOINT_HINT, "idle");
    updateProviderRows();
  }

  async function commitSettingsKey({ required = false } = {}) {
    cancelKeyCheck();
    const input = surface?.querySelector("#api-key"); const status = surface?.querySelector("#api-key-status");
    if (!input || !status) return false;
    const value = input.value.trim(); const preset = providerFor(loadSettings().preset);
    if (surface.querySelector("#settings-panel")?.dataset.preset !== preset.id) return false;
    /*
     * A blur with an unchanged key re-states a verdict the status line already
     * shows — and rewriting it mid-click shifts the controls underneath the
     * pointer. Nothing changed, so say nothing and touch nothing.
     */
    if (!required && value && value === lastKeyCommit.value) return lastKeyCommit.result;
    if (!value) {
      lastKeyCommit = { value: "", result: false };
      if (preset.id === "openrouter") openrouterKeyValid = false;
      if (getApiKey(loadSettings())) {
        applyPatch({ api_key: "" });
        setKeyStatus(status, "Key removed.", "hint");
        if (preset.id === "custom_endpoint") void runEndpointDiscovery();
      } else setKeyStatus(status, required ? "Enter a key first." : keyIdleWhisper(preset), required ? "invalid" : "idle");
      updateProviderRows();
      return false;
    }
    const previousKey = getApiKey(loadSettings());
    const check = keyCheck = new AbortController();
    const result = await validateKeyForPreset({ key: value, presetId: preset.id, statusEl: status, signal: check.signal, required, onShake: () => input.classList.add("shake-once") });
    if (check.signal.aborted || providerFor(loadSettings().preset).id !== preset.id) return false;
    keyCheck = null;
    lastKeyCommit = { value, result: !!result };
    if (result) applyPatch({ api_key: value });
    if (result && preset.id === "custom_endpoint" && value !== previousKey) void runEndpointDiscovery();
    if (preset.id === "openrouter") {
      openrouterKeyValid = !!result;
      updateProviderRows();
    }
    return result;
  }

  /*
   * The pane is mounted by the settings sheet, not by this module: there is one
   * settings surface in the product, and Model is a section of it. The sheet
   * owns the frame and the gutter; this mounts only bare rows and whatever
   * expands beneath the selected one — never a container of its own.
   */
  function mountPane(host) {
    surface = host;
    const settings = loadSettings();
    const preset = providerFor(settings.preset);
    const selectedRow = selectedRowId(settings);
    surface.innerHTML = `<section id="settings-panel"><div class="provider-list" role="radiogroup" aria-label="Where answers come from">${PROVIDER_ROWS.map((row) => providerRowMarkup(row, row.id === selectedRow)).join("")}</div></section>`;
    const conditionalHost = document.createElement("div");
    conditionalHost.id = "settings-conditional-sections";
    surface.querySelector(`[data-provider-item="${selectedRow}"] .provider-body-slot`).append(conditionalHost);
    wireProviderControl();
    renderConditionalSections();
    if (surface.querySelector("#api-key")?.value.trim()) commitSettingsKey();
    if (preset.id === "custom_endpoint") void runEndpointDiscovery();
    return unmountPane;
  }

  function unmountPane() {
    if (!surface) return;
    resetKeyInput();
    disposeConditionalComboboxes();
    surface = null;
    purpose = "settings";
    recoveryStatus = "";
    readyCallback = null;
  }

  function open({ focusKey = false, trigger = defaultTrigger, purpose: nextPurpose = "settings", status = "", onReady = null } = {}) {
    activeTrigger = trigger || defaultTrigger;
    purpose = nextPurpose;
    readyCallback = onReady;
    recoveryStatus = status;
    if (surface) {
      renderConditionalSections();
      openSettingsSheet({ section: "model", trigger: activeTrigger });
      return;
    }
    lastKeyCommit = { value: null, result: false };
    const coarsePointer = window.matchMedia?.("(pointer: coarse)")?.matches;
    openSettingsSheet({
      section: "model",
      trigger: activeTrigger,
      initialFocus: () => (focusKey && !coarsePointer ? surface?.querySelector("#api-key") : null),
    });
  }

  function close() {
    if (!surface) return;
    closeSettingsSheet();
  }

  function syncProvider() {
    if (surface && surface.querySelector("#settings-panel")?.dataset.preset !== providerFor(loadSettings().preset).id) {
      resetKeyInput();
      renderConditionalSections();
    }
  }

  return {
    open,
    close,
    mountPane,
    clearSensitiveInputs,
    isOpen: () => !!surface,
    syncProvider,
  };
}

function keyIdleWhisper(preset) {
  return preset.id === "custom_endpoint" ? "Optional" : "";
}
function apiKeyPlaceholder(presetId) { return presetId === "openrouter" ? "sk-or-v1-…" : "API key"; }
import { BUTTON_TAG } from "../../core/html/markup.js";

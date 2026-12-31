import { defaultProviderSettings, normalizeProviderSettings, providerFor } from "../provider/provider-registry.js";
import { saveApiKey } from "./credential-store.js";

export const SETTINGS_KEY = "rh-web-settings";
let currentSettings = null;
const subscribers = new Set();

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key !== SETTINGS_KEY) return;
    currentSettings = null;
    const settings = loadSettings();
    for (const subscriber of subscribers) subscriber(settings);
  });
}

/** @returns {Record<string, any>} */
export function loadSettings() {
  if (currentSettings) return currentSettings;
  const defaults = defaultProviderSettings();
  try {
    const parsed = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return defaults;
    delete parsed.api_key;
    // Obsolete provider URLs must never inherit a different provider's key.
    if (parsed.preset && parsed.preset !== providerFor(parsed.preset).id) {
      delete parsed.base_url;
      delete parsed.model;
      delete parsed.transcribe_model;
      delete parsed.generation_setup;
    }
    delete parsed.token;
    delete parsed.agent;
    delete parsed.agents;
    const preset = providerFor(parsed.preset).id;
    const providers = normalizeProviderSettings(parsed.providers, { [preset]: parsed });
    const active = providers[preset] || normalizeProviderSettings({ [preset]: parsed })[preset];
    providers[preset] = active;
    currentSettings = { ...defaults, ...parsed, preset, ...active, providers };
    return currentSettings;
  } catch {
    currentSettings = defaults;
    return currentSettings;
  }
}

/** @param {Record<string, any>} settings */
export function saveSettings(settings) {
  const preset = providerFor(settings.preset).id;
  const providers = normalizeProviderSettings(settings.providers);
  providers[preset] = normalizeProviderSettings({ [preset]: settings })[preset];
  const { api_key, token, agent, agents, ...persistable } = /** @type {Record<string, any>} */ ({ ...settings, preset, providers });
  const cached = { ...persistable };
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(persistable));
  saveApiKey({ ...settings, preset, api_key });
  currentSettings = cached;
  for (const subscriber of subscribers) subscriber(currentSettings);
}

export const getSettings = loadSettings;

/** Legacy auto and untouched profiles follow the browser without changing the stored profile. */
export function outputLanguage(settings = loadSettings()) {
  const value = settings?.output_language;
  if (value === "en" || value === "zh") return value;
  return /^en\b/i.test(globalThis.navigator?.language || "") ? "en" : "zh";
}

/** @param {Record<string, any>} values */
export function patchSettings(values) {
  saveSettings({ ...loadSettings(), ...values });
  return currentSettings;
}

/** @param {(settings: Record<string, any>) => void} subscriber */
export function subscribeSettings(subscriber) {
  subscribers.add(subscriber);
  return () => subscribers.delete(subscriber);
}

/** Test/dev storage replacement hook; production settings stay memory-owned. */
export function resetSettingsCache() {
  currentSettings = null;
}

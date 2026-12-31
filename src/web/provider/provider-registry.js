export const PROVIDERS = Object.freeze({
  openrouter: Object.freeze({
    id: "openrouter",
    label: "OpenRouter",
    recommended: true,
    model_source: "catalog",
    base_url: "https://openrouter.ai/api/v1",
    kind: "openai-compatible",
    requires_key: true,
    model: "anthropic/claude-sonnet-5",
    transcribe_model: "google/gemini-2.5-flash",
  }),
  custom_endpoint: Object.freeze({
    id: "custom_endpoint",
    label: "Custom",
    model_source: "custom",
    base_url: "",
    kind: "openai-compatible",
    requires_key: false,
    allows_key: true,
    requires_base_url: true,
    key_label: "API key",
    model: "",
    transcribe_model: "",
  }),
});

export function providerFor(id) {
  return Object.hasOwn(PROVIDERS, id) ? PROVIDERS[id] : PROVIDERS.openrouter;
}

/** @returns {Record<string, any>} */
export function defaultProviderSettings() {
  const provider = PROVIDERS.openrouter;
  return {
    preset: provider.id,
    base_url: provider.base_url,
    model: provider.model,
    transcribe_model: provider.transcribe_model,
    reasoning: "",
    session_only: false,
    providers: providerDefaults(),
  };
}

/** @param {string} id @param {Record<string, any>} [current] @returns {Record<string, any>} */
export function settingsForProvider(id, current = {}) {
  const provider = providerFor(id);
  const currentProvider = providerFor(current.preset);
  const providers = normalizeProviderSettings(current.providers);
  providers[currentProvider.id] = settingsSlot(currentProvider, current);
  const restored = settingsSlot(provider, providers[provider.id]);
  return {
    ...current,
    preset: provider.id,
    ...restored,
    providers,
  };
}

function providerDefaults() {
  return Object.fromEntries(Object.values(PROVIDERS).map((provider) => [provider.id, settingsSlot(provider)]));
}

/** @param {any} value @param {Record<string, any>} [fallbacks] @returns {Record<string, any>} */
export function normalizeProviderSettings(value, fallbacks = {}) {
  const providers = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return providers;
  for (const [id, slot] of Object.entries(value)) {
    const provider = Object.hasOwn(PROVIDERS, id) && PROVIDERS[id];
    if (!provider || !slot || typeof slot !== "object" || Array.isArray(slot)) continue;
    providers[provider.id] = settingsSlot(provider, slot, fallbacks[provider.id]);
  }
  return providers;
}

function stringField(value, fallback, name, defaultValue = "") {
  if (typeof value?.[name] === "string") return value[name];
  if (typeof fallback?.[name] === "string") return fallback[name];
  return defaultValue;
}

function settingsSlot(provider, value = {}, fallback = {}) {
  return {
    base_url: stringField(value, fallback, "base_url", provider.base_url),
    model: stringField(value, fallback, "model", provider.model),
    transcribe_model: stringField(value, fallback, "transcribe_model", provider.transcribe_model),
    reasoning: stringField(value, fallback, "reasoning"),
  };
}

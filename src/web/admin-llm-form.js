import { iconSvg } from "../core/html/icons.js";
import { buttonMarkup } from "../core/html/markup.js";
import { fieldMarkup, wireField } from "../ui/primitives/field.js";

const errors = {
  invalid_url: "Use an HTTPS address or localhost.",
  ssrf_blocked: "This address is not allowed. Choose another endpoint.",
  auth_failed: "The upstream rejected the API key.",
  upstream_error: "Could not reach the model upstream.",
  write_failed: "Failed to write configuration on the server.",
};

/** Each unlock owns a fresh form and request slot. Disposing retires both, even during JSON parsing. */
export function mountAdminForm(root, session, localize) {
  root.insertAdjacentHTML("beforeend", adminMarkup());
  const form = root.querySelector("#admin-llm-form");
  const field = name => form.querySelector(`#admin-llm-${name}`);
  const base = field("base-url");
  const model = field("model");
  const transcription = field("transcribe-model");
  const clear = field("clear-key");
  const retry = field("retry");
  const reset = field("reset");
  const status = form.querySelector("[data-admin-llm-status]");
  const { input: key, toggle } = wireField(form, {
    id: "admin-llm-api-key", toggleId: "admin-llm-api-key-toggle",
    renderToggle: visible => iconSvg(visible ? "eye-off" : "eye"),
  });
  const keyHint = field("api-key-hint");
  key.removeAttribute("aria-describedby");
  let ready = false;
  let hasSavedKey = false;
  let active = true;
  let request = null;
  let sequence = 0;

  function clearSecret() {
    key.value = "";
    if (key.type !== "password") {
      key.type = "password";
      toggle.setAttribute("aria-pressed", "false");
      toggle.setAttribute("aria-label", "Show key");
      toggle.innerHTML = iconSvg("eye");
    }
  }
  function updateKeyHint() {
    keyHint.hidden = !hasSavedKey;
    if (!hasSavedKey) {
      keyHint.textContent = "";
      key.removeAttribute("aria-describedby");
      return;
    }
    keyHint.textContent = clear.checked ? "Saving will remove this key." : "Leave blank to keep the existing key.";
    key.setAttribute("aria-describedby", keyHint.id);
    localize(keyHint);
  }
  clear.addEventListener("change", () => {
    if (!hasSavedKey) return;
    if (clear.checked) clearSecret();
    updateKeyHint();
  });
  key.addEventListener("input", () => {
    if (!key.value || !clear.checked) return;
    clear.checked = false;
    updateKeyHint();
  });

  function controls() {
    for (const input of [base, model, transcription, key]) {
      input.disabled = !ready;
      input.readOnly = !!request;
    }
    for (const button of [toggle, field("test"), field("save"), reset]) button.disabled = !ready || !!request;
    retry.hidden = ready || !!request;
    retry.disabled = !!request;
    clear.closest("label").hidden = !hasSavedKey;
    clear.disabled = !ready || !hasSavedKey || !!request;
  }
  function notice(text, tone) {
    status.textContent = text;
    status.className = `key-status ${tone}${text ? " visible" : ""}`;
    localize(form);
  }
  function apply(data) {
    if (!["web", "env", "none"].includes(data?.source) || typeof data.model !== "string" || typeof data.base_url !== "string") throw new Error();
    base.value = data.base_url;
    model.value = transcription.placeholder = data.model;
    transcription.value = data.transcribe_model || "";
    const source = data.source === "web" ? "Web override" : data.source === "env" ? "Environment variable" : "Not configured";
    hasSavedKey = data.has_api_key === true;
    form.querySelector("[data-admin-llm-source]").textContent = source;
    form.querySelector("[data-key-badge]").textContent = !hasSavedKey ? "No key configured" :
      /^••••(?:.{4})?$/u.test(data.api_key_masked) ? data.api_key_masked : "••••";
    reset.hidden = data.source !== "web";
    clear.checked = false;
    clearSecret();
    ready = true;
    updateKeyHint();
  }
  async function run(method) {
    const reading = method === "GET";
    const testing = method === "POST";
    if (!active || !session.unlocked || request || reading === ready || (method === "DELETE" && reset.hidden)) return;
    const id = ++sequence;
    const controller = request = new AbortController();
    const current = () => active && session.unlocked && id === sequence && request === controller;
    controls();
    notice(reading ? "Loading server model configuration…" : testing ? "Testing…" : "Saving…", "busy");
    const failure = reading ? "Could not load server model configuration." : testing ? errors.upstream_error : errors.write_failed;
    try {
      const send = testing || method === "PUT";
      const response = await fetch(`/api/admin/llm-config${testing ? "/test" : ""}`, {
        method, cache: "no-store", signal: controller.signal,
        headers: send ? { ...session.authHeaders(), "Content-Type": "application/json" } : session.authHeaders(),
        body: send ? JSON.stringify({
          base_url: base.value.trim(), model: model.value.trim(), transcribe_model: transcription.value.trim(),
          api_key: key.value.trim() || undefined, clear_api_key: hasSavedKey && clear.checked, verify: testing ? undefined : false,
        }) : undefined,
      });
      if (!current()) return;
      const data = await response.json();
      if (!current()) return;
      if (!response.ok || (testing && !data?.ok)) {
        const code = data?.error?.code;
        notice(!reading && Object.hasOwn(errors, code) ? errors[code] : failure, "invalid");
      } else if (testing) {
        notice("Connection succeeded.", "valid");
      } else {
        apply(data);
        if (!reading) {
          await session.refresh();
          if (!current()) return;
        }
        notice(reading ? "" : method === "PUT" ? "Saved" : "Reverted to environment configuration.", reading ? "idle" : "valid");
      }
    } catch {
      if (current()) notice(failure, "invalid");
    } finally {
      if (current()) {
        request = null;
        controls();
      }
    }
  }
  for (const [name, method] of Object.entries({ retry: "GET", test: "POST", save: "PUT", reset: "DELETE" })) {
    const button = field(name);
    // Preserve a mouse user's text selection without stealing focus back after an async response.
    button.addEventListener("mousedown", event => {
      if (event.button === 0 && form.contains(document.activeElement) && document.activeElement instanceof HTMLInputElement) event.preventDefault();
    });
    button.addEventListener("click", () => void run(method));
  }
  void run("GET");
  return () => {
    active = false;
    sequence++;
    request?.abort();
    clearSecret();
    form.remove();
  };
}

function adminMarkup() {
  const opts = { autocomplete: "off", autocapitalize: "none", autocorrect: "off", spellcheck: "false" };
  const action = (name, label) => buttonMarkup({ bare: true, id: `admin-llm-${name}`, label,
    className: name === "save" ? "web-primary" : "composer-ghost", hidden: name === "retry" || name === "reset" });
  return `<div class="settings-section admin-llm-section" id="admin-llm-form" data-admin-llm>
    <div class="settings-sheet-row">
      <div class="settings-sheet-copy">
        <span class="settings-sheet-label">Server model configuration</span>
        <small class="settings-sheet-sub" data-key-badge></small>
      </div>
      <span class="settings-sheet-control server-settings-value" data-admin-llm-source></span>
    </div>
    <div class="settings-advanced-grid">
      ${fieldMarkup({ ...opts, id: "admin-llm-base-url", label: "Base URL", placeholder: "https://openrouter.ai/api/v1" })}
      ${fieldMarkup({ ...opts, id: "admin-llm-model", label: "Model", placeholder: "gpt-4o-mini" })}
      ${fieldMarkup({ ...opts, id: "admin-llm-transcribe-model", label: "Transcribe model (optional)" })}
    </div>
    ${fieldMarkup({ ...opts, id: "admin-llm-api-key", type: "password", label: "API key", autocomplete: "new-password",
      hint: "Leave blank to keep the existing key.", hintAttrs: { hidden: true }, toggleId: "admin-llm-api-key-toggle", toggleHtml: iconSvg("eye") })}
    <label hidden class="settings-row remember-row" for="admin-llm-clear-key">
      <span class="switch-copy"><strong>Clear saved API key</strong></span>
      <span class="switch"><input id="admin-llm-clear-key" type="checkbox" role="switch"><span class="switch-track" aria-hidden="true"></span></span>
    </label>
    <div class="settings-action-row">${action("test", "Test connection")}${action("save", "Save configuration")}${action("reset", "Reset to environment")}${action("retry", "Retry")}</div>
    <small class="key-status idle" data-admin-llm-status role="status"></small>
  </div>`;
}

import { isBlockedAddress } from "./fetch-page.js";

/*
 * Server-side LLM configuration manager with web override (llm-config.json)
 * falling back to environment variables (LLM_*).
 *
 * All reads return redacted metadata; plaintext API keys never leave this
 * module in responses or logs. Updates validate URL/SSRF rules, optionally
 * verify upstream auth, write atomically with 0600 permissions, and hot-swap
 * a single immutable snapshot reference so in-flight requests finish cleanly.
 */

const TEST_TIMEOUT_MS = 10_000;

export class LlmConfigError extends Error {
  /** @param {number} status @param {string} message @param {string} code */
  constructor(status, message, code) {
    super(message);
    this.name = "LlmConfigError";
    this.status = status;
    this.code = code;
  }
}

/** @param {string} key */
export function maskApiKey(key) {
  const value = String(key || "");
  if (!value) return "";
  if (value.length <= 8) return "••••";
  return `••••${value.slice(-4)}`;
}

/** @param {unknown} text @param {string[]} [secrets] */
export function sanitizeErrorText(text, secrets = []) {
  let out = String(text ?? "");
  for (const secret of secrets) {
    if (secret && secret.length >= 4) out = out.split(secret).join("[redacted]");
  }
  return out;
}

/** @param {string} value @returns {number[] | null} */
function parseIpv4(value) {
  const parts = String(value).split(".");
  if (parts.length !== 4) return null;
  const out = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    out.push(n);
  }
  return out;
}

/** @param {string} value @returns {boolean} */
function isLoopbackIp(value) {
  const clean = String(value || "").replace(/^\[|\]$/g, "").toLowerCase().replace(/%.*$/, "");
  const v4 = parseIpv4(clean);
  if (v4) return v4[0] === 127;
  if (clean === "::1") return true;
  if (clean.startsWith("::ffff:")) {
    const mapped = parseIpv4(clean.slice(7));
    if (mapped) return mapped[0] === 127;
  }
  return false;
}

/** @param {string} hostname */
export function isLoopbackHost(hostname) {
  const host = String(hostname || "").replace(/^\[|\]$/g, "").toLowerCase();
  if (!host) return false;
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  return isLoopbackIp(host);
}

/**
 * Validates an admin-configured LLM base URL.
 * - Allows explicit loopback URLs (localhost, *.localhost, 127.x.x.x, ::1) over http or https.
 * - Allows public HTTPS URLs whose DNS records do not resolve to private/loopback/metadata/link-local ranges.
 * - Rejects file:, non-http(s), credentials, RFC1918, link-local, CGNAT, cloud metadata, and unparseable URLs.
 *
 * @param {unknown} rawUrl
 * @param {{ resolveHost?: ((hostname: string) => Promise<string[]>) | null }} [options]
 * @returns {Promise<string>}
 */
export async function validateLlmBaseUrl(rawUrl, { resolveHost = null } = {}) {
  const trimmed = String(rawUrl ?? "").trim().replace(/\/+$/, "");
  if (!trimmed) throw new LlmConfigError(400, "Base URL is required.", "invalid_url");
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new LlmConfigError(400, "Base URL must be a valid URL.", "invalid_url");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new LlmConfigError(400, "Base URL must use http:// or https://.", "invalid_url");
  }
  if (parsed.username || parsed.password) {
    throw new LlmConfigError(400, "Base URL must not include credentials.", "invalid_url");
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host) throw new LlmConfigError(400, "Base URL must include a host.", "invalid_url");

  if (isLoopbackHost(host)) {
    return trimmed;
  }

  // Non-loopback endpoints must use HTTPS.
  if (parsed.protocol !== "https:") {
    throw new LlmConfigError(400, "Public model endpoints must use HTTPS.", "invalid_url");
  }

  if (parseIpv4(host) || host.includes(":")) {
    if (isBlockedAddress(host)) {
      throw new LlmConfigError(403, "That address is blocked for security reasons.", "ssrf_blocked");
    }
    return trimmed;
  }

  if (resolveHost) {
    /** @type {string[]} */
    let addresses;
    try {
      addresses = await resolveHost(host);
    } catch {
      throw new LlmConfigError(502, "Could not resolve the model host.", "upstream_error");
    }
    if (!Array.isArray(addresses) || !addresses.length) {
      throw new LlmConfigError(502, "Could not resolve the model host.", "upstream_error");
    }
    if (addresses.some((addr) => isBlockedAddress(addr))) {
      throw new LlmConfigError(403, "That hostname resolves to a blocked address.", "ssrf_blocked");
    }
  }
  return trimmed;
}

/**
 * @typedef {{
 *   baseUrl: string,
 *   apiKey: string,
 *   model: string,
 *   transcribeModel: string,
 *   allowedModels: Set<string>,
 *   ready: boolean,
 *   source: "web" | "env" | "none",
 *   updatedAt: string | null,
 * }} LlmSnapshot
 */

/**
 * @param {{
 *   storage: any,
 *   envConfig: { llmBaseUrl: string, llmApiKey: string, llmModel: string, llmTranscribeModel: string },
 *   upstreamFetch?: typeof fetch,
 *   resolveHost?: ((hostname: string) => Promise<string[]>) | null,
 *   now?: () => number,
 *   log?: (message: string) => void,
 * }} options
 */
export function createLlmConfigManager({
  storage,
  envConfig,
  upstreamFetch = globalThis.fetch,
  resolveHost = null,
  now = Date.now,
  log = () => {},
}) {
  /** @param {any} fileRecord @returns {LlmSnapshot} */
  function buildSnapshot(fileRecord) {
    const hasFile = !!(fileRecord && typeof fileRecord === "object" && !Array.isArray(fileRecord));
    const hasEnv = !!(envConfig.llmApiKey || envConfig.llmModel);
    const baseUrl = String(hasFile ? (fileRecord.base_url || "") : (envConfig.llmBaseUrl || "")).trim().replace(/\/+$/, "");
    const apiKey = String(hasFile ? (fileRecord.api_key ?? "") : (envConfig.llmApiKey || ""));
    const model = String(hasFile ? (fileRecord.model || "") : (envConfig.llmModel || "")).trim();
    const transcribeRaw = String(hasFile ? (fileRecord.transcribe_model || "") : (envConfig.llmTranscribeModel || "")).trim();
    const transcribeModel = transcribeRaw || model;
    const allowedModels = new Set([model, transcribeModel].filter(Boolean));
    const ready = !!(baseUrl && apiKey && model);
    const source = hasFile ? "web" : (hasEnv ? "env" : "none");
    const updatedAt = hasFile && typeof fileRecord.updated_at === "string" ? fileRecord.updated_at : null;
    return Object.freeze({ baseUrl, apiKey, model, transcribeModel, allowedModels, ready, source, updatedAt });
  }

  /** @type {LlmSnapshot | null} */
  let active = null;
  /** @type {Promise<LlmSnapshot> | null} */
  let loading = null;

  async function ensureLoaded() {
    if (active) return active;
    if (!loading) {
      loading = (async () => {
        let fileRecord = null;
        if (typeof storage?.readLlmConfig === "function") {
          try {
            fileRecord = await storage.readLlmConfig();
          } catch {
            log("Could not read llm-config.json; falling back to environment config.");
            fileRecord = null;
          }
        }
        active = buildSnapshot(fileRecord);
        return active;
      })().finally(() => { loading = null; });
    }
    return loading;
  }

  /** @param {LlmSnapshot} snapshot */
  function toPublicInfo(snapshot) {
    return {
      configured: snapshot.ready,
      has_api_key: !!snapshot.apiKey,
      api_key_masked: maskApiKey(snapshot.apiKey),
      base_url: snapshot.baseUrl,
      model: snapshot.model,
      transcribe_model: snapshot.transcribeModel,
      source: snapshot.source,
      updated_at: snapshot.updatedAt,
    };
  }

  /** @param {any} input @param {LlmSnapshot} current */
  function resolveCandidate(input, current) {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new LlmConfigError(400, "Expected a JSON configuration object.", "invalid_input");
    }
    const baseUrl = Object.hasOwn(input, "base_url")
      ? String(input.base_url ?? "").trim().replace(/\/+$/, "")
      : current.baseUrl;
    const model = Object.hasOwn(input, "model")
      ? String(input.model ?? "").trim()
      : current.model;
    const transcribeRaw = Object.hasOwn(input, "transcribe_model")
      ? String(input.transcribe_model ?? "").trim()
      : (Object.hasOwn(input, "model") && !current.transcribeModel ? model : current.transcribeModel);
    const transcribeModel = transcribeRaw || model;
    const clearKey = input.clear_api_key === true;
    let apiKey = current.apiKey;
    if (clearKey) {
      apiKey = "";
    } else if (typeof input.api_key === "string" && input.api_key.trim().length > 0) {
      apiKey = input.api_key.trim();
    }
    return { baseUrl, model, transcribeModel, apiKey };
  }

  /**
   * @param {{ baseUrl: string, apiKey: string }} target
   * @param {{ signal?: AbortSignal | null }} [options]
   */
  async function probeUpstream(target, { signal = null } = {}) {
    const timeout = AbortSignal.timeout(TEST_TIMEOUT_MS);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    /** @type {Record<string, string>} */
    const headers = { Accept: "application/json" };
    if (target.apiKey) headers.Authorization = `Bearer ${target.apiKey}`;
    let response;
    try {
      response = await upstreamFetch(`${target.baseUrl}/models`, {
        method: "GET",
        headers,
        redirect: "error",
        signal: combined,
      });
    } catch (error) {
      if (signal?.aborted) throw new LlmConfigError(499, "Cancelled.", "cancelled");
      log(`LLM config test failed: ${sanitizeErrorText(error instanceof Error ? error.message : String(error), [target.apiKey])}`);
      throw new LlmConfigError(502, "Could not reach the model upstream.", "upstream_error");
    }
    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel().catch(() => {});
      throw new LlmConfigError(502, "The upstream rejected the API key.", "auth_failed");
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new LlmConfigError(502, "The upstream returned an error.", "upstream_error");
    }
    let modelCount = null;
    try {
      const json = await response.json();
      if (Array.isArray(json?.data)) modelCount = json.data.length;
    } catch {}
    return { ok: true, model_count: modelCount };
  }

  return {
    getSnapshot: ensureLoaded,
    async publicInfo() {
      return toPublicInfo(await ensureLoaded());
    },
    async statusFields() {
      const snapshot = await ensureLoaded();
      return {
        model: snapshot.model,
        transcribe_model: snapshot.transcribeModel,
        llm_ready: snapshot.ready,
      };
    },
    /** @param {any} input @param {{ signal?: AbortSignal | null }} [options] */
    async testConnection(input, { signal = null } = {}) {
      const current = await ensureLoaded();
      const candidate = resolveCandidate(input, current);
      const validUrl = await validateLlmBaseUrl(candidate.baseUrl, { resolveHost });
      return probeUpstream({ baseUrl: validUrl, apiKey: candidate.apiKey }, { signal });
    },
    /** @param {any} input @param {{ signal?: AbortSignal | null }} [options] */
    async update(input, { signal = null } = {}) {
      const current = await ensureLoaded();
      const candidate = resolveCandidate(input, current);
      const validUrl = await validateLlmBaseUrl(candidate.baseUrl, { resolveHost });
      if (input.verify === true) {
        await probeUpstream({ baseUrl: validUrl, apiKey: candidate.apiKey }, { signal });
      }
      const record = {
        base_url: validUrl,
        api_key: candidate.apiKey,
        model: candidate.model,
        transcribe_model: candidate.transcribeModel,
        updated_at: new Date(now()).toISOString(),
      };
      if (typeof storage?.writeLlmConfig !== "function") {
        throw new LlmConfigError(500, "Server storage cannot persist LLM configuration.", "write_failed");
      }
      try {
        await storage.writeLlmConfig(record);
      } catch (error) {
        log(`Failed to persist llm-config.json: ${sanitizeErrorText(error instanceof Error ? error.message : String(error), [candidate.apiKey])}`);
        throw new LlmConfigError(500, "Failed to write model configuration.", "write_failed");
      }
      // Atomic in-memory hot-reload: replace the immutable snapshot reference.
      const next = buildSnapshot(record);
      active = next;
      return toPublicInfo(next);
    },
    async reset() {
      await ensureLoaded();
      if (typeof storage?.deleteLlmConfig === "function") {
        try {
          await storage.deleteLlmConfig();
        } catch (error) {
          log(`Failed to remove llm-config.json: ${error instanceof Error ? error.message : String(error)}`);
          throw new LlmConfigError(500, "Failed to remove saved model configuration.", "write_failed");
        }
      }
      const next = buildSnapshot(null);
      active = next;
      return toPublicInfo(next);
    },
  };
}

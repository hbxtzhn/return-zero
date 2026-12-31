import { buildAnswerMessages } from "../../core/prompts/answering-v1.js";
import { buildAuthorMessages } from "../../core/prompts/authoring-v1.js";
import { buildExplainerMessages } from "../../core/prompts/explainer-v1.js";
import { buildTranscribeMessages } from "../../core/prompts/transcribe-v1.js";
import { ProviderError, normalizeProviderError } from "./errors.js";
import { addressSpaceHint } from "./model-endpoint.js";
import { explorationStream, withExploration } from "./exploration.js";
import { adaptBranchGeneration, adaptTextGeneration } from "./generation-events.js";
import { providerFor } from "./provider-registry.js";
import { outputLanguage } from "../settings/settings.js";

export function createProvider(settings, apiKey) {
  const preset = providerFor(settings?.preset);
  const model = settings?.model || preset.model;
  return new OpenAICompatibleProvider({
    baseUrl: settings?.base_url || preset.base_url,
    apiKey,
    model,
    transcribeModel: settings?.transcribe_model || preset.transcribe_model || model,
    reasoningEffort: settings?.reasoning || "",
    outputLanguage: outputLanguage(settings),
  });
}

export class OpenAICompatibleProvider {
  /** @param {any} [options] */
  constructor({ baseUrl, apiKey, model, transcribeModel, reasoningEffort = "", outputLanguage = "auto", extraHeaders = {}, title = "Return Zero" } = {}) {
    this.baseUrl = normalizeBaseUrl(baseUrl);
    this.apiKey = apiKey || "";
    this.model = model || "anthropic/claude-sonnet-5";
    this.transcribeModel = transcribeModel || this.model;
    this.reasoningEffort = reasoningEffort || "";
    // Applies to explainers and branch answers; imported sources keep their language.
    this.outputLanguage = outputLanguage || "auto";
    this.extraHeaders = extraHeaders || {};
    this.title = title;
  }

  tuning() {
    return this.reasoningEffort ? { reasoning_effort: this.reasoningEffort } : {};
  }

  async *authorDocument(source, signal) {
    const body = {
      model: this.model,
      messages: buildAuthorMessages(source),
      stream: true,
      temperature: 0.2,
      ...this.tuning(),
    };
    yield* adaptTextGeneration(streamOpenAICompatible({
      url: chatCompletionsUrl(this.baseUrl),
      apiKey: this.apiKey,
      body,
      signal,
      extraHeaders: this.extraHeaders,
      title: this.title,
    }));
  }

  /** @param {{question?: string, onExplore?: (questions: string[]) => void}} [input] @param {AbortSignal} [signal] */
  async *authorExplainer({ question, onExplore } = {}, signal) {
    const body = {
      model: this.model,
      messages: withExploration(buildExplainerMessages({ question, language: this.outputLanguage }), onExplore),
      stream: true,
      temperature: 0.35,
      ...this.tuning(),
    };
    yield* adaptTextGeneration(explorationStream(streamOpenAICompatible({
      url: chatCompletionsUrl(this.baseUrl),
      apiKey: this.apiKey,
      body,
      signal,
      extraHeaders: this.extraHeaders,
      title: this.title,
    }), onExplore));
  }

  async *answerBranch(context, signal) {
    const body = {
      model: this.model,
      messages: withExploration(buildAnswerMessages(context, { language: this.outputLanguage }), context.onExplore),
      stream: true,
      temperature: 0.4,
      ...this.tuning(),
    };
    yield* adaptBranchGeneration(explorationStream(streamOpenAICompatible({
      url: chatCompletionsUrl(this.baseUrl),
      apiKey: this.apiKey,
      body,
      signal,
      extraHeaders: this.extraHeaders,
      title: this.title,
    }), context.onExplore), { fallbackTitle: context?.fallbackTitle });
  }

  repositoryText(messages, signal) {
    return this.requestText(messages, signal, this.outputLanguage === "en" ? "Repository answer too long. Narrow the question." : "仓库讲解过长，请缩小问题范围。");
  }

  async requestText(messages, signal, lengthError = "Answer too long.") {
    let reply = "";
    for await (const text of streamOpenAICompatible({
      url: chatCompletionsUrl(this.baseUrl), apiKey: this.apiKey,
      body: { model: this.model, messages, stream: true, temperature: 0.1, ...this.tuning() },
      signal, extraHeaders: this.extraHeaders, title: this.title,
    })) {
      reply += text;
      if (reply.length > 48000) throw new Error(lengthError);
    }
    return reply;
  }

  async *transcribePages(input, signal) {
    yield* adaptTextGeneration(streamOpenAICompatible({
      url: chatCompletionsUrl(this.baseUrl), apiKey: this.apiKey,
      body: { model: this.transcribeModel, messages: buildTranscribeMessages(input), stream: true, temperature: 0.1, ...this.tuning() },
      signal, extraHeaders: this.extraHeaders, title: this.title,
    }));
  }

}

/**
 * @param {{
 *   url: string,
 *   apiKey?: string,
 *   body: any,
 *   signal?: AbortSignal,
 *   extraHeaders?: Record<string, string>,
 *   title?: string,
 * }} input
 */
export async function* streamOpenAICompatible({ url, apiKey, body, signal, extraHeaders = {}, title = "Return Zero" }) {
  let response;
  try {
    /** @type {Record<string, string>} */
    const headers = {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
      ...extraHeaders,
    };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    if (url.startsWith("https://openrouter.ai/")) {
      if (globalThis.location?.origin) headers["HTTP-Referer"] = globalThis.location.origin;
      headers["X-Title"] = title;
    }
    // Discovery reached this endpoint the same way; generation has to declare the same
    // address space or the model list would load and every answer would fail.
    response = await fetch(url, { method: "POST", headers, body: JSON.stringify(body), signal, ...addressSpaceHint(url) });
  } catch (err) {
    throw normalizeProviderError(err);
  }
  if (!response.ok) throw await responseError(response);
  if (!response.body) throw new ProviderError("The provider did not return a stream.", { code: "no_stream" });

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const events = buffer.split(/\r?\n\r?\n/);
      buffer = events.pop() || "";
      for (const event of events) {
        const text = parseOpenAISseEvent(event);
        if (text) yield text;
      }
    }
    if (buffer) {
      const text = parseOpenAISseEvent(buffer);
      if (text) yield text;
    }
  } catch (err) {
    throw normalizeProviderError(err);
  } finally {
    try { reader.releaseLock(); } catch {}
  }
}

export function parseOpenAISseEvent(eventText) {
  const lines = String(eventText || "").split(/\r?\n/);
  let out = "";
  for (const line of lines) {
    if (!line.startsWith("data:")) continue;
    const data = line.slice(5).trimStart();
    if (!data || data === "[DONE]") continue;
    let json;
    try { json = JSON.parse(data); } catch { continue; }
    if (json.error) throw new ProviderError(json.error.message || "The provider returned an error.", { code: json.error.code || "provider_error" });
    out += json.choices?.[0]?.delta?.content || json.choices?.[0]?.message?.content || "";
  }
  return out;
}

async function responseError(response) {
  let detail = "";
  let providerCode = "";
  try {
    const text = await response.text();
    if (text) {
      try {
        const json = JSON.parse(text);
        detail = json.error?.message || json.message || "";
        providerCode = json.error?.code || json.code || "";
      } catch {
        detail = text.slice(0, 180);
      }
    }
  } catch {}
  const status = response.status;
  const prefix = status === 401 ? "Bad or missing API key"
    : status === 429 ? "Rate limited by the provider"
      : `Provider returned HTTP ${status}`;
  // The self-hosted server's own refusals (its daily cap) are worded for the reader already.
  const ownMessage = providerCode === "daily_limit_reached" && detail;
  return new ProviderError(ownMessage ? detail : detail ? `${prefix}: ${detail}` : prefix, {
    status,
    code: providerCode || String(status),
    retryable: status !== 401 && status !== 403,
  });
}

function normalizeBaseUrl(baseUrl) {
  const value = String(baseUrl || "").trim().replace(/\/+$/, "");
  if (!value) throw new ProviderError("A provider base URL is required.", { code: "missing_base_url", retryable: false });
  return value;
}

function chatCompletionsUrl(baseUrl) {
  return /\/chat\/completions$/.test(baseUrl) ? baseUrl : `${baseUrl}/chat/completions`;
}

import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export const MIN_ADMIN_KEY_LENGTH = 12;
export const MIN_AGENT_TOKEN_LENGTH = 32;
export const DEFAULT_LLM_BASE_URL = "https://openrouter.ai/api/v1";

function localDocuments(home) {
  const share = path.join(home, ".local", "share");
  const current = path.join(share, "return-zero", "documents");
  const previous = path.join(share, "sidelearn", "preview", "documents");
  return !existsSync(current) && existsSync(previous) ? previous : current;
}

/**
 * Server configuration, read from environment variables only. See
 * docs/deploy.md for the meaning of each variable.
 * @param {Record<string, string | undefined>} env
 * @param {string} [home]
 */
export function loadServerConfig(env = process.env, home = os.homedir()) {
  const adminKey = String(env.ADMIN_KEY ?? "");
  const localOnly = env.RETURN_ZERO_LOCAL === "1";
  const host = String(env.HOST || "127.0.0.1");
  if (localOnly && (host !== "127.0.0.1" || adminKey)) {
    throw new Error("RETURN_ZERO_LOCAL requires HOST=127.0.0.1 and no ADMIN_KEY. Never enable it behind a proxy.");
  }
  if (!localOnly && !adminKey) throw new Error("ADMIN_KEY is required. Set it to a private value of at least 12 characters.");
  if (!localOnly && adminKey.length < MIN_ADMIN_KEY_LENGTH) {
    throw new Error(`ADMIN_KEY must be at least ${MIN_ADMIN_KEY_LENGTH} characters.`);
  }
  const port = Number(env.PORT || 8787);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("PORT must be an integer between 0 and 65535.");
  // Long enough that guessing is hopeless, so agents need no lockout of their own.
  const agentToken = String(env.AGENT_TOKEN || "");
  if (agentToken && agentToken.length < MIN_AGENT_TOKEN_LENGTH) throw new Error(`AGENT_TOKEN must be at least ${MIN_AGENT_TOKEN_LENGTH} characters.`);
  if (agentToken && agentToken === adminKey) throw new Error("AGENT_TOKEN must differ from ADMIN_KEY.");
  // A second way to read X posts; without it import_link does with FxTwitter alone.
  const xread = { url: String(env.XREAD_URL || "").trim().replace(/\/+$/, ""), token: String(env.XREAD_TOKEN || "") };
  if (!xread.url !== !xread.token) throw new Error("Set XREAD_URL and XREAD_TOKEN together, or neither.");
  if (xread.url && !/^https?:\/\/[^/]/.test(xread.url)) throw new Error("XREAD_URL must be an absolute http(s) URL.");
  const dailyLimit = Number(env.DAILY_LLM_LIMIT || 200);
  if (!Number.isInteger(dailyLimit) || dailyLimit < 0) throw new Error("DAILY_LLM_LIMIT must be a non-negative integer.");
  const usageTimeZone = String(env.USAGE_TZ || "UTC");
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: usageTimeZone });
  } catch {
    throw new Error(`USAGE_TZ is not a valid IANA time zone: ${usageTimeZone}`);
  }
  const llmBaseUrl = String(env.LLM_BASE_URL || DEFAULT_LLM_BASE_URL).trim().replace(/\/+$/, "");
  let parsedBase;
  try {
    parsedBase = new URL(llmBaseUrl);
  } catch {
    throw new Error("LLM_BASE_URL must be an absolute http(s) URL.");
  }
  if (!["http:", "https:"].includes(parsedBase.protocol)) throw new Error("LLM_BASE_URL must use http: or https:.");
  const llmModel = String(env.LLM_MODEL || "").trim();
  return Object.freeze({
    adminKey,
    port,
    host,
    localOnly,
    dataDir: String(env.RABBITHOLE_DIR || (localOnly ? localDocuments(home) : path.join(home, ".rabbithole"))),
    llmBaseUrl,
    llmApiKey: String(env.LLM_API_KEY || ""),
    llmModel,
    llmTranscribeModel: String(env.LLM_TRANSCRIBE_MODEL || "").trim() || llmModel,
    dailyLimit,
    usageTimeZone,
    agentToken,
    xread: xread.url ? xread : null,
    // Test-only: lets /api/fetch reach loopback fixture servers. Off unless
    // set to exactly "1"; never set it on a real deployment.
    fetchAllowPrivate: env.FETCH_ALLOW_PRIVATE_ADDRESSES === "1",
  });
}

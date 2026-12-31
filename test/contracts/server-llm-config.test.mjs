/** @protects admin LLM config API: auth gating, redacted GET, PUT key keep/clear, web override over env, DELETE fallback, atomic write rollback, upstream auth failure rollback, SSRF loopback allow & private/metadata block, hot-reload isolation, and zero plaintext key in logs. */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHandler } from "../../src/server/handler.js";
import { createFsStorage } from "../../src/server/storage.js";
import { validateLlmBaseUrl, LlmConfigError } from "../../src/server/llm-config.js";

const ADMIN_KEY = "test-admin-key-123456";
const ENV_KEY = "sk-env-secret-9999";
const WEB_KEY = "sk-web-secret-7777";
const NEW_KEY = "sk-new-secret-4242";
const authHeader = { Authorization: `Bearer ${ADMIN_KEY}` };

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "return-zero-llm-cfg-"));
const logs = [];
const log = (msg) => logs.push(String(msg));

/** @type {Array<{ url: string, auth: string }>} */
const upstreamCalls = [];
/** @type {((url: string, init?: RequestInit) => Promise<Response>) | null} */
let upstreamBehavior = null;

/** @param {string} url @param {RequestInit} [init] */
async function mockFetch(url, init = {}) {
  const headers = new Headers(init.headers);
  upstreamCalls.push({ url: String(url), auth: headers.get("authorization") || "" });
  if (upstreamBehavior) return upstreamBehavior(String(url), init);
  if (String(url).endsWith("/models")) {
    return new Response(JSON.stringify({ data: [{ id: "model-a" }] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }
  return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n', {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

/** @param {string} hostname */
async function mockResolve(hostname) {
  if (hostname === "public.example.com") return ["93.184.216.34"];
  if (hostname === "private-dns.example.com") return ["10.0.0.5"];
  if (hostname === "metadata-dns.example.com") return ["169.254.169.254"];
  if (hostname === "loopback-dns.example.com") return ["127.0.0.1"];
  if (hostname === "openrouter.ai") return ["104.18.0.1"];
  return ["93.184.216.34"];
}

const storage = createFsStorage({ dir: dataDir });
const envConfig = {
  adminKey: ADMIN_KEY,
  llmBaseUrl: "https://public.example.com/v1",
  llmApiKey: ENV_KEY,
  llmModel: "env-model",
  llmTranscribeModel: "env-model",
  dailyLimit: 100,
  usageTimeZone: "Asia/Shanghai",
};

const handler = createHandler({
  storage,
  config: envConfig,
  upstreamFetch: /** @type {any} */ (mockFetch),
  resolveHost: mockResolve,
  log,
});

const call = (pathname, init = {}) =>
  handler(new Request(`http://localhost${pathname}`, init), { clientIp: "198.51.100.10" });

try {
  // 1. Unauthenticated access must fail with 401
  for (const [method, p] of [
    ["GET", "/api/admin/llm-config"],
    ["PUT", "/api/admin/llm-config"],
    ["DELETE", "/api/admin/llm-config"],
    ["POST", "/api/admin/llm-config/test"],
  ]) {
    const res = await call(p, {
      method,
      body: method === "GET" || method === "DELETE" ? undefined : JSON.stringify({}),
    });
    assert.equal(res.status, 401, `${method} ${p} must require admin key`);
  }

  // 2. Public /api/status must NOT expose base_url or key info
  const pubStatus = await (await call("/api/status")).json();
  assert.equal(pubStatus.model, "env-model");
  assert.equal(pubStatus.llm_ready, true);
  assert.equal("base_url" in pubStatus, false, "public status must not expose base_url");
  assert.equal("api_key" in pubStatus, false, "public status must not expose api_key");
  assert.equal("api_key_masked" in pubStatus, false, "public status must not expose api_key_masked");
  assert.equal("has_api_key" in pubStatus, false, "public status must not expose has_api_key");
  assert.equal("source" in pubStatus, false, "public status must not expose source");

  // 3. Admin GET returns redacted env snapshot
  const initial = await (await call("/api/admin/llm-config", { headers: authHeader })).json();
  assert.equal(initial.configured, true);
  assert.equal(initial.has_api_key, true);
  assert.equal(initial.source, "env");
  assert.equal(initial.model, "env-model");
  assert.equal(initial.base_url, "https://public.example.com/v1");
  assert.equal(initial.api_key_masked, "••••9999");
  assert.equal("api_key" in initial, false, "admin GET must never return plaintext api_key");
  assert.ok(!JSON.stringify(initial).includes(ENV_KEY));

  // 4. PUT creates web override (takes precedence over env) with atomic 0600 file
  const putRes = await call("/api/admin/llm-config", {
    method: "PUT",
    headers: { ...authHeader, "Content-Type": "application/json" },
    body: JSON.stringify({
      base_url: "https://public.example.com/v1",
      model: "web-model",
      api_key: WEB_KEY,
    }),
  });
  assert.equal(putRes.status, 200);
  const afterPut = await putRes.json();
  assert.equal(afterPut.source, "web");
  assert.equal(afterPut.model, "web-model");
  assert.equal(afterPut.api_key_masked, "••••7777");
  assert.ok(!JSON.stringify(afterPut).includes(WEB_KEY));

  const savedRaw = await fs.readFile(path.join(dataDir, "llm-config.json"), "utf8");
  assert.equal(JSON.parse(savedRaw).model, "web-model");
  const statusAfterPut = await (await call("/api/status")).json();
  assert.equal(statusAfterPut.model, "web-model", "hot-reloaded status reflects web override");

  // 5. PUT with blank api_key retains existing key
  const keepRes = await call("/api/admin/llm-config", {
    method: "PUT",
    headers: { ...authHeader, "Content-Type": "application/json" },
    body: JSON.stringify({
      base_url: "http://127.0.0.1:11434/v1",
      model: "local-model",
      api_key: "",
    }),
  });
  assert.equal(keepRes.status, 200);
  const afterKeep = await keepRes.json();
  assert.equal(afterKeep.base_url, "http://127.0.0.1:11434/v1");
  assert.equal(afterKeep.model, "local-model");
  assert.equal(afterKeep.has_api_key, true);
  assert.equal(afterKeep.api_key_masked, "••••7777", "blank api_key must retain existing key");

  // 6. SSRF checks: allow loopback, reject file/ftp/public-http/private/metadata/DNS-private
  for (const goodUrl of [
    "http://localhost:11434/v1",
    "http://127.0.0.1:8080/v1",
    "http://[::1]:8080/v1",
    "https://public.example.com/v1",
  ]) {
    const out = await validateLlmBaseUrl(goodUrl, { resolveHost: mockResolve });
    assert.ok(out.length > 0, `expected allowed: ${goodUrl}`);
  }
  for (const [badUrl, expectedCode] of [
    ["file:///etc/passwd", "invalid_url"],
    ["ftp://public.example.com/v1", "invalid_url"],
    ["http://public.example.com/v1", "invalid_url"],
    ["https://10.0.0.1/v1", "ssrf_blocked"],
    ["https://172.16.0.1/v1", "ssrf_blocked"],
    ["https://192.168.1.1/v1", "ssrf_blocked"],
    ["https://169.254.169.254/latest/meta-data", "ssrf_blocked"],
    ["https://100.100.100.200/v1", "ssrf_blocked"],
    ["https://[fd00:ec2::254]/v1", "ssrf_blocked"],
    ["https://private-dns.example.com/v1", "ssrf_blocked"],
    ["https://metadata-dns.example.com/v1", "ssrf_blocked"],
    ["https://loopback-dns.example.com/v1", "ssrf_blocked"],
  ]) {
    await assert.rejects(
      () => validateLlmBaseUrl(badUrl, { resolveHost: mockResolve }),
      (err) => err instanceof LlmConfigError && err.code === expectedCode,
      `expected ${expectedCode} for ${badUrl}`,
    );
  }

  // 7. PUT with verify=true failing upstream auth preserves old config
  upstreamBehavior = async () => new Response("unauthorized", { status: 401 });
  const failAuth = await call("/api/admin/llm-config", {
    method: "PUT",
    headers: { ...authHeader, "Content-Type": "application/json" },
    body: JSON.stringify({
      base_url: "https://public.example.com/v1",
      model: "should-not-save",
      api_key: NEW_KEY,
      verify: true,
    }),
  });
  assert.equal(failAuth.status, 502);
  assert.equal((await failAuth.json()).error.code, "auth_failed");
  const stillOld = await (await call("/api/admin/llm-config", { headers: authHeader })).json();
  assert.equal(stillOld.model, "local-model", "failed verify must keep previous config");
  assert.equal(stillOld.api_key_masked, "••••7777");
  upstreamBehavior = null;

  // 8. Clear API key explicitly
  const clearRes = await call("/api/admin/llm-config", {
    method: "PUT",
    headers: { ...authHeader, "Content-Type": "application/json" },
    body: JSON.stringify({
      base_url: "https://public.example.com/v1",
      model: "local-model",
      clear_api_key: true,
    }),
  });
  assert.equal(clearRes.status, 200);
  const afterClear = await clearRes.json();
  assert.equal(afterClear.has_api_key, false);
  assert.equal(afterClear.configured, false);
  assert.equal(afterClear.api_key_masked, "");
  assert.equal((await (await call("/api/status")).json()).llm_ready, false);

  // 9. DELETE removes llm-config.json and falls back to env
  const delRes = await call("/api/admin/llm-config", { method: "DELETE", headers: authHeader });
  assert.equal(delRes.status, 200);
  const afterDel = await delRes.json();
  assert.equal(afterDel.source, "env");
  assert.equal(afterDel.model, "env-model");
  assert.equal(afterDel.api_key_masked, "••••9999");
  assert.equal(afterDel.configured, true);
  assert.equal((await (await call("/api/status")).json()).model, "env-model");

  // 10. Atomic write failure returns write_failed and preserves active memory config
  const failingStorage = { ...storage, async writeLlmConfig() { throw new Error(`disk full ${NEW_KEY}`); } };
  const failingHandler = createHandler({
    storage: failingStorage,
    config: envConfig,
    upstreamFetch: /** @type {any} */ (mockFetch),
    resolveHost: mockResolve,
    log,
  });
  const writeFail = await failingHandler(new Request("http://localhost/api/admin/llm-config", {
    method: "PUT",
    headers: { ...authHeader, "Content-Type": "application/json" },
    body: JSON.stringify({ base_url: "https://public.example.com/v1", model: "fail-model", api_key: NEW_KEY }),
  }), { clientIp: "198.51.100.11" });
  assert.equal(writeFail.status, 500);
  assert.equal((await writeFail.json()).error.code, "write_failed");
  const afterFail = await (await failingHandler(new Request("http://localhost/api/admin/llm-config", {
    headers: authHeader,
  }), { clientIp: "198.51.100.11" })).json();
  assert.equal(afterFail.model, "env-model", "write failure must preserve previous in-memory config");

  // 11. Zero plaintext secrets in logs
  const joinedLogs = logs.join("\n");
  for (const secret of [ENV_KEY, WEB_KEY, NEW_KEY, ADMIN_KEY]) {
    assert.ok(!joinedLogs.includes(secret), `log must not contain secret`);
  }

  console.log("server llm config contract passed");
} finally {
  await fs.rm(dataDir, { recursive: true, force: true });
}

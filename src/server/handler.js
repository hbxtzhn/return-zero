import { extractNodeAssetRefs, maxAssetBytes, validateAssetName } from "../core/assets.js";
import { assetsOrphanedByDeletion } from "../core/hole-host.js";
import { assertSafeHoleId, assertSafeIngestId } from "../core/store.js";
import { holeIdFromPathname } from "../web/hole-id.js";
import { bearerKey, createThrottle, keysMatch } from "./auth.js";
import { LlmConfigError, createLlmConfigManager, sanitizeErrorText } from "./llm-config.js";
import { addPreloads, cspFromShell, documentMeta, prepareShellTemplate, readPreloads, renderShell, SITE_NAME } from "./shell.js";
import { createUsageCounter } from "./usage.js";
import { PageFetchError, createPageFetcher } from "./fetch-page.js";
import { createAgentApi } from "./agent-api.js";
import { createLinkImporter } from "./import-link.js";
import { createLinkReader } from "./link-reader.js";
import { createMcpEndpoint } from "./mcp.js";
import { createSourceReader } from "./source-article.js";

/*
 * The whole server as one fetch-style function: (Request) => Promise<Response>.
 * It serves the static web build, stores documents, and forwards model calls
 * with the server's own provider key. All product logic stays in the browser.
 *
 * Nothing here depends on Node beyond what the injected storage and static
 * file reader provide, so a Workers host can wrap the same handler later.
 */

const MAX_HOLE_BYTES = 64 * 1024 * 1024;
const MAX_JSON_BYTES = 1024 * 1024;
const MAX_LLM_BODY_BYTES = 48 * 1024 * 1024;

export const CONFLICT_MESSAGE = "This document changed elsewhere. Reload to get the latest.";
export const BASE_REVISION_HEADER = "x-rabbithole-base-revision";

const ROBOTS_TXT = "User-agent: *\nDisallow: /\n";

/** For files that came from other sites: opened on their own, they run no scripts and are not part of this site. */
const FOREIGN_CSP = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:";

class HttpError extends Error {
  /** @param {number} status @param {string} message @param {string} [code] @param {Record<string, string>} [headers] */
  constructor(status, message, code = "", headers = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

/**
 * @param {{
 *   storage: any,
 *   config: { adminKey: string, localOnly?: boolean, llmBaseUrl: string, llmApiKey: string, llmModel: string, llmTranscribeModel: string, dailyLimit: number, usageTimeZone: string, fetchAllowPrivate?: boolean, agentToken?: string, xread?: { url: string, token: string } | null },
 *   version?: string,
 *   staticFiles?: { read: (path: string) => Promise<Uint8Array | null> } | null,
 *   upstreamFetch?: typeof fetch,
 *   pageTransport?: import("./fetch-page.js").PageTransport,
 *   resolveHost?: ((hostname: string) => Promise<string[]>) | null,
 *   extractArticle?: ((html: string, pageUrl: URL, options?: { signal?: AbortSignal | null }) => Promise<import("../web/ingest/article.js").Article>) | null,
 *   now?: () => number,
 *   log?: (message: string) => void,
 * }} options
 * @returns {(request: Request, info?: { clientIp?: string, localPort?: number }) => Promise<Response>}
 */
export function createHandler({ storage, config, version = "dev", staticFiles = null, upstreamFetch = globalThis.fetch, pageTransport = upstreamFetch, resolveHost = null, extractArticle = null, now = Date.now, log = () => {} }) {
  const password = storage.adminPassword;
  const credential = () => password?.credential(config.adminKey) ?? config.adminKey;
  const throttle = createThrottle({ now });
  const fetchPage = createPageFetcher({ upstreamFetch: pageTransport, resolveHost, allowPrivateAddresses: !!config.fetchAllowPrivate });
  const usage = createUsageCounter({ storage, limit: config.dailyLimit, timeZone: config.usageTimeZone, now });
  const readSource = createSourceReader({ fetchPage, storage, extractArticle });
  const agentApi = createAgentApi({ storage, queueHole, nextRevision, now });
  const links = createLinkReader({ upstreamFetch, xread: config.xread });
  const handleMcp = createMcpEndpoint({ api: agentApi, importLink: createLinkImporter({ agentApi, readSource, links, log }), log });
  const llmConfig = createLlmConfigManager({ storage, envConfig: config, upstreamFetch, resolveHost, now, log });
  /** @type {Map<string, Promise<unknown>>} */
  const holeQueues = new Map();
  /** @type {{ html: string, csp: string, preloads: ReturnType<typeof readPreloads> } | null} */
  let shell = null;

  /** One document's writes run one after another, so the revision check and the write are atomic. @template T @param {string} holeId @param {() => Promise<T>} task @returns {Promise<T>} */
  function queueHole(holeId, task) {
    const previous = holeQueues.get(holeId) || Promise.resolve();
    const run = previous.then(task, task);
    const settled = run.then(() => {}, () => {});
    holeQueues.set(holeId, settled);
    void settled.then(() => { if (holeQueues.get(holeId) === settled) holeQueues.delete(holeId); });
    return run;
  }

  /**
   * "unlocked" when the request carries the admin key. A wrong key counts
   * toward the throttle wherever it is presented.
   * @param {Request} request @param {string} ip
   */
  function authState(request, ip) {
    if (config.localOnly) return { presented: false, ok: true };
    const key = bearerKey(request);
    if (!key) return { presented: false, ok: false };
    const wait = throttle.retryAfter(ip);
    if (wait) throw tooManyAttempts(wait);
    if (keysMatch(key, credential())) return { presented: true, ok: true };
    throttle.fail(ip);
    return { presented: true, ok: false };
  }

  /** @param {Request} request @param {string} ip */
  function requireAdmin(request, ip) {
    const auth = authState(request, ip);
    if (!auth.ok) throw new HttpError(401, auth.presented ? "The admin key is not valid." : "Unlock editing to do this.", "unauthorized");
  }

  async function handle(/** @type {Request} */ request, /** @type {{ clientIp?: string, localPort?: number }} */ info = {}) {
    const url = new URL(request.url);
    if (config.localOnly) {
      // Never infer local trust from a reverse proxy's socket or forwarded IP.
      const host = `127.0.0.1:${info.localPort}`;
      const headers = request.headers;
      const origin = headers.get("origin");
      const site = headers.get("sec-fetch-site");
      const forwarded = [...headers.keys()].some(h => h === "forwarded" || h.startsWith("x-forwarded-") || h === "cf-connecting-ip" || h === "x-real-ip");
      if (info.clientIp !== "127.0.0.1" || !info.localPort || headers.get("host") !== host || url.origin !== `http://${host}` || forwarded ||
          (origin && origin !== url.origin) || (site && site !== "same-origin" && site !== "none" && url.pathname.startsWith("/api/")) ||
          (!origin && !["GET", "HEAD"].includes(request.method))) {
        throw new HttpError(403, "Local access requires a direct same-origin connection.", "local_only");
      }
    }
    const ip = request.headers.get("cf-connecting-ip") || info.clientIp || "unknown";
    const method = request.method.toUpperCase();
    const pathname = url.pathname;

    if (pathname === "/robots.txt" && (method === "GET" || method === "HEAD")) {
      return new Response(method === "HEAD" ? null : ROBOTS_TXT, { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=3600" } });
    }
    if (pathname === "/api" || pathname.startsWith("/api/")) return api(request, url, method, ip);
    if (pathname === "/mcp") return mcp(request, url, method);
    if (method !== "GET" && method !== "HEAD") return text("Method not allowed.", 405);
    return serveStatic(url, method);
  }

  /** @param {Request} request @param {URL} url @param {string} method @param {string} ip */
  async function api(request, url, method, ip) {
    const parts = url.pathname.split("/").slice(2).map((part) => {
      try { return decodeURIComponent(part); } catch { throw new HttpError(400, "Malformed path."); }
    });
    const route = `${method} ${parts.map((part, index) => (index === 0 ? part : ":")).join("/")}`;

    switch (route) {
      case "GET status": {
        const auth = authState(request, ip);
        const statusFields = await llmConfig.statusFields();
        return json({
          mode: "server",
          version,
          unlocked: auth.ok,
          ...(config.localOnly ? { local_only: true } : {}),
          ...statusFields,
          ...(auth.ok ? { usage: await usage.snapshot() } : {}),
        });
      }
      case "POST unlock": {
        const wait = throttle.retryAfter(ip);
        if (wait) throw tooManyAttempts(wait);
        if (config.localOnly) throw new HttpError(404, "Local editing is already enabled.");
        const body = await readJson(request, 4096);
        const candidate = typeof body?.key === "string" ? body.key : "";
        if (password?.configured) {
          const verified = await password.verify(candidate);
          if (verified === null) throw new HttpError(429, "Try again shortly.", "busy", { "Retry-After": "1" });
          if (verified) return json({ token: credential() });
        } else if (keysMatch(candidate, config.adminKey)) return new Response(null, { status: 204, headers: noStore() });
        throttle.fail(ip);
        throw new HttpError(401, "That key is not valid.", "unauthorized");
      }
      case "GET holes":
        authState(request, ip);
        return json(await storage.listHoles());
      case "GET library": {
        authState(request, ip);
        const summaries = await storage.listHoles();
        const etag = `"${libraryRevision(summaries)}"`;
        if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers: { ...noStore(), ETag: etag } });
        const holes = [];
        for (const summary of summaries) {
          const hole = await storage.loadHole(summary.hole_id).catch(() => null);
          if (hole) holes.push(hole);
        }
        return json({ holes }, 200, { ETag: etag });
      }
      case "GET holes/:": {
        authState(request, ip);
        const hole = await storage.loadHole(holeIdParam(parts[1]));
        if (!hole) throw new HttpError(404, "No such document.", "not_found");
        return json(hole);
      }
      case "PUT holes/:": {
        requireAdmin(request, ip);
        const holeId = holeIdParam(parts[1]);
        const hole = await readJson(request, MAX_HOLE_BYTES);
        if (!hole || typeof hole !== "object" || String(hole.hole_id) !== holeId) throw new HttpError(400, "The document id does not match its address.");
        const base = request.headers.get(BASE_REVISION_HEADER) ?? "";
        return queueHole(holeId, async () => {
          const stored = await storage.loadHole(holeId);
          const current = stored ? String(stored.updated_at ?? "") : "";
          if (current !== base) throw new HttpError(409, CONFLICT_MESSAGE, "conflict");
          const updatedAt = nextRevision(current, now());
          await storage.saveHole(hole, { updatedAt });
          // A client may have requested cleanup before its document write.
          // Only a successful revision check can make deleted cards' files orphaned.
          if (stored) {
            const live = new Set(hole.nodes.map(node => node.id));
            const deletedNodes = stored.nodes.filter(node => !live.has(node.id));
            const names = assetsOrphanedByDeletion({ deletedNodes, remainingNodes: hole.nodes, extractRefs: extractNodeAssetRefs });
            for (const name of names) {
              try { await storage.deleteAsset(holeId, name); }
              catch { log("Could not clean up a removed card's asset"); }
            }
          }
          return json({ updated_at: updatedAt });
        });
      }
      case "DELETE holes/:": {
        requireAdmin(request, ip);
        const holeId = holeIdParam(parts[1]);
        const base = request.headers.get(BASE_REVISION_HEADER);
        await queueHole(holeId, async () => {
          if (base !== null && (await storage.loadHole(holeId))?.updated_at !== base) {
            throw new HttpError(409, CONFLICT_MESSAGE, "conflict");
          }
          await storage.deleteHole(holeId);
        });
        return new Response(null, { status: 204, headers: noStore() });
      }
      case "PUT holes/:/:": {
        if (parts[2] !== "view") break;
        requireAdmin(request, ip);
        const holeId = holeIdParam(parts[1]);
        const body = await readJson(request, MAX_JSON_BYTES);
        await queueHole(holeId, () => storage.saveViewState(holeId, body?.view_state ?? null));
        return new Response(null, { status: 204, headers: noStore() });
      }
      case "GET holes/:/:": {
        if (parts[2] !== "assets") break;
        authState(request, ip);
        const id = holeIdParam(parts[1]);
        return json(url.searchParams.get("versions") === "1" ? await storage.listAssetVersions(id) : await storage.listAssets(id));
      }
      case "GET holes/:/:/:": {
        if (parts[2] !== "assets") break;
        authState(request, ip);
        const name = assetParam(parts[3]);
        const tags = request.headers.get("if-none-match")?.split(",").map((tag) => tag.trim().replace(/^W\//, ""));
        const asset = await storage.readVersionedAsset(holeIdParam(parts[1]), name,
          (version) => tags?.includes("*") || tags?.includes(`"${version}"`));
        if (!asset) throw new HttpError(404, "No such asset.", "not_found");
        const type = contentType(name);
        const immutable = url.searchParams.get("v") === asset.version;
        return new Response(asset.bytes, { status: asset.bytes === null ? 304 : 200, headers: {
          "Content-Type": type, ETag: `"${asset.version}"`,
          "Cache-Control": immutable ? "private, max-age=31536000, immutable" : "private, max-age=0, must-revalidate",
          ...(type === "image/svg+xml" ? { "Content-Security-Policy": FOREIGN_CSP } : {}) } });
      }
      case "PUT holes/:/:/:": {
        if (parts[2] !== "assets") break;
        requireAdmin(request, ip);
        const name = assetParam(parts[3]);
        const bytes = await readBytes(request, maxAssetBytes(name));
        await storage.putAsset(holeIdParam(parts[1]), name, bytes);
        return new Response(null, { status: 204, headers: noStore() });
      }
      case "DELETE holes/:/:/:": {
        if (parts[2] !== "assets") break;
        requireAdmin(request, ip);
        const holeId = holeIdParam(parts[1]), name = assetParam(parts[3]);
        await queueHole(holeId, async () => {
          const stored = await storage.loadHole(holeId);
          if (stored?.nodes.some(node => extractNodeAssetRefs(node).has(name))) return;
          await storage.deleteAsset(holeId, name);
        });
        return new Response(null, { status: 204, headers: noStore() });
      }
      case "POST staging": {
        requireAdmin(request, ip);
        return json(await storage.createStaging());
      }
      case "PUT staging/:/:": {
        requireAdmin(request, ip);
        const name = assetParam(parts[2]);
        const bytes = await readBytes(request, maxAssetBytes(name));
        await storage.putStagedAsset(ingestIdParam(parts[1]), name, bytes);
        return new Response(null, { status: 204, headers: noStore() });
      }
      case "POST staging/:/:": {
        if (parts[2] !== "adopt") break;
        requireAdmin(request, ip);
        const body = await readJson(request, MAX_JSON_BYTES);
        return json(await storage.adoptStagedAssets(holeIdParam(body?.hole_id), ingestIdParam(parts[1])));
      }
      case "DELETE staging/:": {
        requireAdmin(request, ip);
        await storage.discardStaging(ingestIdParam(parts[1]));
        return new Response(null, { status: 204, headers: noStore() });
      }
      case "GET fetch": {
        requireAdmin(request, ip);
        const target = url.searchParams.get("url") || "";
        if (!target) throw new HttpError(400, "Add ?url= with the address to fetch.");
        try {
          const page = await fetchPage(target, { signal: request.signal, githubHeader: url.searchParams.get("githubHeader") === "1" });
          page.headers.set("Content-Security-Policy", FOREIGN_CSP);
          return page;
        } catch (error) {
          if (error instanceof PageFetchError) throw new HttpError(error.status, error.message, error.code, error.headers);
          throw error;
        }
      }
      case "GET admin/:": {
        if (parts[1] !== "llm-config") break;
        requireAdmin(request, ip);
        return json(await llmConfig.publicInfo());
      }
      case "PUT admin/:": {
        if (parts[1] === "password") {
          if (config.localOnly || !password) throw new HttpError(404, "Password changes are unavailable.");
          requireAdmin(request, ip);
          const body = await readJson(request, 4096);
          const value = body?.password;
          if (typeof value !== "string" || value.trim() !== value || Array.from(value).length < 12 || value.length > 256 || /[\x00-\x1f]/.test(value)) {
            throw new HttpError(400, "Use 12 to 256 characters without leading or trailing spaces.", "invalid_password");
          }
          // Authorization may have changed while the body was streaming.
          requireAdmin(request, ip);
          if (keysMatch(value, config.adminKey) || keysMatch(value, credential())) throw new HttpError(400, "Choose a different password.", "same_password");
          if (!await password.change(value)) throw new HttpError(409, "Try again shortly.", "busy");
          return json({ token: credential() });
        }
        if (parts[1] !== "llm-config") break;
        requireAdmin(request, ip);
        const body = await readJson(request, MAX_JSON_BYTES);
        try {
          return json(await llmConfig.update(body, { signal: request.signal }));
        } catch (error) {
          if (error instanceof LlmConfigError) throw new HttpError(error.status, error.message, error.code);
          throw error;
        }
      }
      case "DELETE admin/:": {
        if (parts[1] !== "llm-config") break;
        requireAdmin(request, ip);
        try {
          return json(await llmConfig.reset());
        } catch (error) {
          if (error instanceof LlmConfigError) throw new HttpError(error.status, error.message, error.code);
          throw error;
        }
      }
      case "POST admin/:/:": {
        if (parts[1] !== "llm-config" || parts[2] !== "test") break;
        requireAdmin(request, ip);
        const body = await readJson(request, MAX_JSON_BYTES);
        try {
          return json(await llmConfig.testConnection(body, { signal: request.signal }));
        } catch (error) {
          if (error instanceof LlmConfigError) throw new HttpError(error.status, error.message, error.code);
          throw error;
        }
      }
      case "POST llm/:/:": {
        if (parts[1] !== "chat" || parts[2] !== "completions") break;
        requireAdmin(request, ip);
        return forwardChat(request);
      }
      default:
        break;
    }
    throw new HttpError(404, "Not found.", "not_found");
  }

  /** @param {Request} request */
  function requireAgent(request) {
    if (!config.agentToken) throw new HttpError(404, "Not found.", "not_found");
    if (!keysMatch(bearerKey(request), config.agentToken)) throw new HttpError(401, "The agent token is not valid.", "unauthorized");
  }

  /** Without sessions there is nothing to stream or end, so only POST. @param {Request} request @param {URL} url @param {string} method */
  async function mcp(request, url, method) {
    requireAgent(request);
    if (method !== "POST") throw new HttpError(405, "Use POST.", "method_not_allowed", { Allow: "POST" });
    const body = await readJson(request, MAX_JSON_BYTES);
    if (Array.isArray(body)) throw new HttpError(400, "Send one message at a time.", "invalid");
    // Links in the answers use the address the agent came to; the proxy knows whether that was HTTPS.
    const secure = request.headers.get("x-forwarded-proto")?.split(",").at(0)?.trim() === "https";
    return handleMcp(request, body, `${secure ? "https:" : url.protocol}//${url.host}`);
  }

  /** @param {Request} request */
  async function forwardChat(request) {
    // Capture one immutable snapshot for the entire lifetime of this request
    // so a concurrent hot-reload only affects subsequent requests.
    const llm = await llmConfig.getSnapshot();
    if (!llm.ready) throw new HttpError(503, "Model calls are not configured on this server.", "llm_unconfigured");
    const body = await readJson(request, MAX_LLM_BODY_BYTES);
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "Expected a JSON chat completion request.");
    if (!llm.allowedModels.has(String(body.model ?? ""))) {
      throw new HttpError(400, `This server only serves ${[...llm.allowedModels].join(" and ")}.`, "model_not_allowed");
    }
    const taken = await usage.take();
    if (!taken.ok) {
      throw new HttpError(429, `Daily model-call limit reached (${taken.used}/${taken.limit}). It resets at midnight ${config.usageTimeZone}.`, "daily_limit_reached");
    }
    /** @type {Record<string, string>} */
    const headers = {
      "Content-Type": "application/json",
      Accept: request.headers.get("accept") || "text/event-stream",
      Authorization: `Bearer ${llm.apiKey}`,
    };
    if (/^https:\/\/openrouter\.ai\//.test(llm.baseUrl)) headers["X-Title"] = SITE_NAME;
    let upstream;
    try {
      upstream = await upstreamFetch(`${llm.baseUrl}/chat/completions`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: request.signal,
      });
    } catch (error) {
      if (request.signal?.aborted) return new Response(null, { status: 499 });
      log(`model upstream unreachable: ${sanitizeErrorText(error instanceof Error ? error.message : String(error), [llm.apiKey])}`);
      throw new HttpError(502, "The model provider could not be reached.", "upstream_unreachable");
    }
    // The browser's key is the admin key: an upstream 401/403 is about the
    // server's provider key and must not read as "your key is wrong".
    if (upstream.status === 401 || upstream.status === 403) {
      await upstream.body?.cancel().catch(() => {});
      throw new HttpError(502, "The model provider rejected this server's API key.", "upstream_auth");
    }
    return new Response(upstream.body, {
      status: upstream.status,
      headers: {
        "Content-Type": upstream.headers.get("content-type") || "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  }

  async function loadShell() {
    if (shell) return shell;
    const bytes = staticFiles ? await staticFiles.read("index.html") : null;
    if (!bytes) throw new HttpError(500, "The web app is not built. Run npm run build.");
    const html = prepareShellTemplate(new TextDecoder().decode(bytes));
    const manifest = await staticFiles?.read("preloads.json").catch(() => null);
    shell = { html, csp: cspFromShell(html), preloads: readPreloads(manifest ?? null, html) };
    return shell;
  }

  /** @param {URL} url @param {string} method */
  async function serveStatic(url, method) {
    const { pathname } = url;
    let relative = pathname.replace(/^\/+/, "");
    try { relative = decodeURIComponent(relative); } catch { return text("Not found.", 404); }
    if (relative && relative !== "index.html" && staticFiles) {
      if (relative.split("/").some((segment) => segment === ".." || segment === "." || segment === "")) return text("Not found.", 404);
      const bytes = await staticFiles.read(relative);
      if (bytes) {
        const version = url.searchParams.get("v");
        const manifest = version ? (await loadShell()).preloads : null;
        const current = manifest?.version === version && manifest.assets.includes(relative);
        return new Response(method === "HEAD" ? null : /** @type {BodyInit} */ (/** @type {unknown} */ (bytes)), {
          headers: { "Content-Type": contentType(relative), "Cache-Control": staticCacheControl(relative, current) },
        });
      }
      // A missing asset is a 404; every other address is the app.
      if (/\.[a-z0-9]+$/i.test(relative)) return text("Not found.", 404);
    }
    const { html, csp, preloads } = await loadShell();
    const holeId = holeIdFromPathname(pathname);
    const hole = holeId ? await storage.loadHole(holeId).catch(() => null) : null;
    const template = addPreloads(html, preloads, !!holeId, hole);
    const page = hole ? renderShell(template, documentMeta(hole)) : template;
    /** @type {Record<string, string>} */
    const headers = { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" };
    if (csp) headers["Content-Security-Policy"] = csp;
    return new Response(method === "HEAD" ? null : page, { headers });
  }

  return async function handler(request, info = {}) {
    let response;
    try {
      response = await handle(request, info);
    } catch (error) {
      response = errorResponse(error, log);
    }
    if (config.localOnly) response.headers.set("X-Frame-Options", "DENY");
    return withCommonHeaders(response);
  };
}

/** @param {unknown} error @param {(message: string) => void} log */
function errorResponse(error, log) {
  if (error instanceof HttpError) {
    return json({ error: { message: error.message, code: error.code || String(error.status) } }, error.status, error.headers);
  }
  const message = error instanceof Error ? error.message : String(error);
  const status = /** @type {any} */ (error)?.statusCode === 409 ? 409 : /^Invalid |must be|exceeds/.test(message) ? 400 : 500;
  if (status === 500) log(`request failed: ${error instanceof Error && error.stack ? error.stack : message}`);
  return json({ error: { message: status === 500 ? "The server could not complete this request." : message, code: String(status) } }, status);
}

/** @param {Response} response */
function withCommonHeaders(response) {
  const headers = new Headers(response.headers);
  headers.set("X-Robots-Tag", "noindex, nofollow");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

/** @param {number} seconds */
function tooManyAttempts(seconds) {
  return new HttpError(429, "Too many wrong keys. Try again later.", "too_many_attempts", { "Retry-After": String(seconds) });
}

/** @param {unknown} value */
function holeIdParam(value) {
  try { return assertSafeHoleId(value); } catch (error) { throw new HttpError(400, error instanceof Error ? error.message : "Invalid document id."); }
}

/** @param {unknown} value */
function ingestIdParam(value) {
  try { return assertSafeIngestId(value); } catch (error) { throw new HttpError(400, error instanceof Error ? error.message : "Invalid ingest id."); }
}

/** @param {unknown} value */
function assetParam(value) {
  try { return validateAssetName(value); } catch (error) { throw new HttpError(400, error instanceof Error ? error.message : "Invalid asset name."); }
}

/** A strictly newer ISO timestamp, so two saves in one millisecond still differ. @param {string} current @param {number} at */
export function nextRevision(current, at) {
  const previous = Date.parse(current);
  const next = Number.isFinite(previous) && previous >= at ? previous + 1 : at;
  return new Date(next).toISOString();
}

/** FNV-1a over the library's ids and revisions. @param {Array<{ hole_id: string, updated_at: any }>} summaries */
function libraryRevision(summaries) {
  let hash = 0x811c9dc5;
  const input = summaries.map((summary) => `${summary.hole_id}@${summary.updated_at}`).join("\n");
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${summaries.length.toString(36)}-${hash.toString(36)}`;
}

/** @param {Request} request @param {number} limit */
async function readBytes(request, limit) {
  const declared = Number(request.headers.get("content-length") || 0);
  if (declared > limit) throw new HttpError(413, `Request exceeds ${Math.round(limit / 1024 / 1024)} MB.`, "too_large");
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => {});
      throw new HttpError(413, `Request exceeds ${Math.round(limit / 1024 / 1024)} MB.`, "too_large");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/** @param {Request} request @param {number} limit */
async function readJson(request, limit) {
  const bytes = await readBytes(request, limit);
  try {
    return JSON.parse(new TextDecoder().decode(bytes) || "null");
  } catch {
    throw new HttpError(400, "Expected a JSON body.");
  }
}

function noStore() {
  return { "Cache-Control": "no-store" };
}

/** @param {unknown} body @param {number} [status] @param {Record<string, string>} [headers] */
function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", ...noStore(), ...headers } });
}

/** @param {string} body @param {number} status */
function text(body, status) {
  return new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8", ...noStore() } });
}

/** @param {string} relative @param {boolean} current */
function staticCacheControl(relative, current) {
  if (current || relative.startsWith("chunks/")) return "public, max-age=31536000, immutable";
  return "public, max-age=0, must-revalidate";
}

const CONTENT_TYPES = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  json: "application/json; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  pdf: "application/pdf",
  txt: "text/plain; charset=utf-8",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
};

/** @param {string} name */
function contentType(name) {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() || "";
  return /** @type {Record<string, string>} */ (CONTENT_TYPES)[ext] || "application/octet-stream";
}

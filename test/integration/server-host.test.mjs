/** @protects the self-hosted server: public reads, admin-key writes, wrong-key throttle, save conflicts, the model proxy's key swap and daily cap, the admin page fetch and its private-address block, and the served HTML shell. */
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { brotliCompressSync, deflateRawSync, deflateSync, gzipSync } from "node:zlib";
import { pageTransport } from "../../src/server/node-page-transport.js";
import { createSourceReader } from "../../src/server/source-article.js";
import { buildHole } from "../support/knowledge-fixtures.mjs";
import { loadServerConfig } from "../../src/server/config.js";
import { createPageFetcher, isBlockedAddress } from "../../src/server/fetch-page.js";
import {
  TEST_ADMIN_KEY,
  TEST_LLM_KEY,
  TEST_MODEL,
  TEST_TRANSCRIBE_MODEL,
  startMockUpstream,
  startServerHost,
} from "../support/server-host.mjs";
import { prepareShellTemplate, renderShell } from "../../src/server/shell.js";

const upstream = await startMockUpstream({ chunkDelayMs: 30 });
const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rabbithole-server-it-"));
let host = await startServerHost({ dataDir, env: { LLM_BASE_URL: upstream.baseUrl, DAILY_LLM_LIMIT: "3" } });
const admin = { Authorization: `Bearer ${TEST_ADMIN_KEY}` };
const sandboxCsp = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:";

try {
  const seeded = buildHole({ title: "Seeded $& $1 $$ Rabbithole <doc> & friends", markdown: "# Seeded $& $1 $$ Rabbithole <doc> & friends\n\nThe **first** paragraph says \"hello\" to every visitor who opens this shared link on a phone or a desktop browser, and keeps going past the cut." });
  await host.storage.saveHole(seeded);

  await verifyVisitorReadsAndWrites(seeded);
  await verifyShell(seeded);
  await verifySaveRoundTripAndConflict(seeded);
  await verifyAssets(seeded);
  await verifyModelProxy();
  await verifyDailyCapPersists();
  await verifyPinnedAddresses();
  await verifyPageFetchRules();
  await verifyPageFetchEndpoint();
  await verifyUnlockAndThrottle();
  await verifyAccessModes();
  console.log("server host verification passed");
} finally {
  await host.close();
  await upstream.close();
  await fs.rm(dataDir, { recursive: true, force: true });
}

/** @param {string} pathname @param {RequestInit} [init] */
function call(pathname, init = {}) {
  return fetch(`${host.baseUrl}${pathname}`, init);
}

async function verifyAccessModes() {
  const home = path.join(dataDir, "home");
  const localEnv = { RETURN_ZERO_LOCAL: "1" };
  const current = path.join(home, ".local", "share", "return-zero", "documents");
  const previous = path.join(home, ".local", "share", "sidelearn", "preview", "documents");
  assert.equal(loadServerConfig(localEnv, home).dataDir, current);
  await fs.mkdir(previous, { recursive: true });
  await fs.writeFile(path.join(previous, "keep"), "unchanged");
  assert.equal(loadServerConfig(localEnv, home).dataDir, previous);
  assert.equal(loadServerConfig({ ...localEnv, RABBITHOLE_DIR: dataDir }, home).dataDir, dataDir);
  await fs.mkdir(current, { recursive: true });
  assert.equal(loadServerConfig(localEnv, home).dataDir, current);
  assert.equal(await fs.readFile(path.join(previous, "keep"), "utf8"), "unchanged");
  assert.deepEqual(await fs.readdir(current), []);
  assert.equal(loadServerConfig(localEnv, home).usageTimeZone, "UTC");
  assert.equal(loadServerConfig({ ...localEnv, USAGE_TZ: "Asia/Taipei" }, home).usageTimeZone, "Asia/Taipei");
  assert.throws(() => loadServerConfig({}), /ADMIN_KEY is required/);
  assert.throws(() => loadServerConfig({ RETURN_ZERO_LOCAL: "1", HOST: "0.0.0.0" }), /127.0.0.1/);
  assert.throws(() => loadServerConfig({ RETURN_ZERO_LOCAL: "1", ADMIN_KEY: TEST_ADMIN_KEY }), /no ADMIN_KEY/);
  const password = "试用的管理密码-2026-第一次";
  const change = (headers, value) => call("/api/admin/password", { method: "PUT", headers, body: JSON.stringify({ password: value }) });
  const login = key => call("/api/unlock", { method: "POST", body: JSON.stringify({ key }) });
  const authorized = async headers => (await (await call("/api/status", { headers })).json()).unlocked;
  assert.equal((await change({}, password)).status, 401);
  assert.equal((await change(admin, "short")).status, 400);
  const changed = await change(admin, password);
  assert.equal(changed.status, 200);
  const first = (await changed.json()).token;
  assert.ok(first && first !== password && first !== TEST_ADMIN_KEY);
  const signedIn = { Authorization: `Bearer ${first}` };
  assert.equal(await authorized(signedIn), true);
  assert.equal(await authorized(admin), false);
  assert.equal((await login(TEST_ADMIN_KEY)).status, 401);
  const record = await fs.readFile(path.join(dataDir, "server/admin-password.json"), "utf8");
  const { salt, digest } = JSON.parse(record);
  assert.equal(first, createHmac("sha256", TEST_ADMIN_KEY).update(`return-zero-session-v1:${salt}:${digest}`).digest("base64url"));
  assert.ok(![first, password, TEST_ADMIN_KEY].some(secret => record.includes(secret)));
  await host.close();
  host = await startServerHost({ dataDir });
  assert.equal(await authorized(signedIn), true);
  assert.equal(await authorized(admin), false);
  assert.equal((await (await login(password)).json()).token, first);
  const second = (await (await change(signedIn, password + "2")).json()).token;
  assert.ok(second && second !== first);
  assert.equal((await login(password)).status, 401);
  assert.equal((await change(signedIn, password)).status, 401);
  assert.equal(await authorized({ Authorization: `Bearer ${second}` }), true);
  await host.close();
  host = await startServerHost({ dataDir: path.join(dataDir, "preview"), env: { ADMIN_KEY: "", RETURN_ZERO_LOCAL: "1" } });
  const local = await (await call("/api/status")).json();
  assert.ok(local.local_only && local.unlocked);
  for (const headers of [{}, { Origin: "https://example.com" }, { Origin: host.baseUrl, "X-Forwarded-For": "127.0.0.1" }, { Origin: host.baseUrl, "Sec-Fetch-Site": "cross-site" }]) {
    assert.equal((await call("/api/staging", { method: "POST", headers })).status, 403);
  }
  const direct = { Origin: host.baseUrl };
  assert.ok((await call("/api/staging", { method: "POST", headers: direct })).ok);
  assert.equal((await change(direct, password)).status, 404);
}

async function verifyVisitorReadsAndWrites(seeded) {
  const status = await (await call("/api/status")).json();
  assert.equal(status.mode, "server");
  assert.equal(status.unlocked, false, "no key: locked");
  assert.equal(status.model, TEST_MODEL);
  assert.equal(status.transcribe_model, TEST_TRANSCRIBE_MODEL);
  assert.equal(status.usage, undefined, "usage belongs to the administrator");
  assert.deepEqual(Object.keys((await (await call("/api/status", { headers: admin })).json()).usage).sort(), ["limit", "resets_at", "used"]);
  assert.equal((await (await call("/api/status", { headers: admin })).json()).unlocked, true, "the admin key unlocks");

  const list = await (await call("/api/holes")).json();
  assert.equal(list.length, 1);
  assert.equal(list[0].hole_id, seeded.hole_id);
  const loaded = await (await call(`/api/holes/${seeded.hole_id}`)).json();
  assert.equal(loaded.title, seeded.title, "visitors read documents");
  const library = await call("/api/library");
  assert.equal(library.status, 200);
  const etag = library.headers.get("etag");
  assert.equal((await library.json()).holes.length, 1, "the library is one response");
  assert.equal((await call("/api/library", { headers: { "If-None-Match": etag || "" } })).status, 304, "an unchanged library is not resent");
  assert.equal((await call(`/api/holes/missing01`)).status, 404);

  const writes = [
    ["PUT", `/api/holes/${seeded.hole_id}`, JSON.stringify(loaded)],
    ["DELETE", `/api/holes/${seeded.hole_id}`],
    ["PUT", `/api/holes/${seeded.hole_id}/view`, JSON.stringify({ view_state: null })],
    ["PUT", `/api/holes/${seeded.hole_id}/assets/paste-a.png`, "x"],
    ["DELETE", `/api/holes/${seeded.hole_id}/assets/paste-a.png`],
    ["POST", "/api/staging"],
    ["POST", "/api/llm/chat/completions", JSON.stringify({ model: TEST_MODEL, messages: [] })],
  ];
  for (const [method, pathname, body] of writes) {
    const response = await call(pathname, { method, body });
    assert.equal(response.status, 401, `${method} ${pathname} needs the admin key`);
  }
  assert.equal(upstream.calls.length, 0, "a visitor never reaches the model");
  assert.equal((await host.storage.listHoles()).length, 1, "nothing was deleted");
  assert.equal((await call(`/api/holes/${seeded.hole_id}`, { method: "PATCH" })).status, 404);
}

async function verifyShell(seeded) {
  for (const pathname of ["/", "/add", `/${seeded.hole_id}`]) {
    const response = await call(pathname);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") || "", /text\/html/);
    assert.equal(response.headers.get("x-robots-tag"), "noindex, nofollow");
    const html = await response.text();
    assert.equal(response.headers.get("cache-control"), "no-cache");
    const modules = [...html.matchAll(/<link rel="modulepreload" href="\.\/chunks\/([^"]+)">/g)].map(match => match[1]);
    assert.equal(new Set(modules).size, modules.length);
    for (const prefix of ["interface-", "server-model-", "chunk-"]) {
      assert.ok(modules.some(name => name.startsWith(prefix)), "missing preload: " + prefix);
    }
    const isDocument = pathname === "/" + seeded.hole_id;
    for (const prefix of ["canvas-runtime-", "workspace-runtime-"]) {
      assert.equal(modules.some(name => name.startsWith(prefix)), isDocument);
    }
    assert.equal(html.includes('rel="preload" as="style" href="./katex.css?v='), isDocument);
    assert.equal(html.includes('rel="preload" as="script" href="./dompurify.js?v='), isDocument);
    assert.match(html, /<meta name="rh-host" content="server">/, "the shell names its host");
    assert.match(html, /<meta name="robots" content="noindex,nofollow">/);
    assert.doesNotMatch(html, /rabbithole\.ing\/og\.jpg|rel="canonical"/, "no upstream canonical address or image");
    const header = response.headers.get("content-security-policy") || "";
    const meta = /<meta http-equiv="Content-Security-Policy" content="([^"]*)">/.exec(html)?.[1] || "";
    assert.ok(header, "CSP header present");
    assert.equal(header, meta.replace(/&#39;/g, "'"), "header and meta carry the same policy");
    const scripts = [...html.matchAll(/<script(?: id="[^"]*")?>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
    assert.ok(scripts.length >= 1, "inline scripts present");
    for (const source of scripts) {
      const hash = createHash("sha256").update(source).digest("base64");
      assert.ok(header.includes(`'sha256-${hash}'`), "every inline script stays allowed by its hash");
    }
  }
  const existingSiteName = prepareShellTemplate('<meta charset="utf-8">\n<meta property="og:type" content="website">\n<meta property="og:site_name" content="Old Brand">');
  assert.match(existingSiteName, /<meta property="og:site_name" content="Return Zero">/, "an existing site name is updated");
  assert.doesNotMatch(existingSiteName, /Old Brand/);
  const special = renderShell('<title>old</title><meta name="description" content="old"><meta property="og:title" content="old"><meta property="og:description" content="old"><meta name="twitter:title" content="old"><meta name="twitter:description" content="old"><meta property="og:type" content="website">', { title: '$& $1 $$ \'quotes\' <tags>', description: '$& $1 $$ \'quotes\' <tags>' });
  assert.match(special, /<title>\$&amp; \$1 \$\$ &#39;quotes&#39; &lt;tags&gt; · Return Zero<\/title>/, "title replacement metacharacters are literal");
  assert.match(special, /<meta property="og:title" content="\$&amp; \$1 \$\$ &#39;quotes&#39; &lt;tags&gt;">/, "OG title replacement metacharacters are literal");
  assert.match(special, /<meta name="twitter:title" content="\$&amp; \$1 \$\$ &#39;quotes&#39; &lt;tags&gt;">/, "Twitter title replacement metacharacters are literal");
  assert.match(special, /<meta name="description" content="\$&amp; \$1 \$\$ &#39;quotes&#39; &lt;tags&gt;">/, "description replacement metacharacters are literal");
  assert.match(special, /<meta property="og:description" content="\$&amp; \$1 \$\$ &#39;quotes&#39; &lt;tags&gt;">/, "OG description replacement metacharacters are literal");
  assert.match(special, /<meta name="twitter:description" content="\$&amp; \$1 \$\$ &#39;quotes&#39; &lt;tags&gt;">/, "Twitter description replacement metacharacters are literal");
  const home = await (await call("/")).text();
  const version = /app\.js\?v=([a-f0-9]{12})/.exec(home)?.[1];
  assert.ok(version);
  for (const file of ["app.js", "styles.css", "mermaid.js", "katex.css", "dompurify.js", "frozen-styles.css", "favicon.svg"]) {
    for (const query of ["", "?v=stale", "?v=000000000000", "?v=" + version]) {
      const response = await call("/" + file + query, { method: "HEAD" });
      assert.equal(response.headers.get("cache-control"), query === "?v=" + version
        ? "public, max-age=31536000, immutable" : "public, max-age=0, must-revalidate", file + query);
    }
  }
  assert.equal((await call("/index.html?v=" + version)).headers.get("cache-control"), "no-cache");
  assert.match(home, /<title>Return Zero — an infinite canvas for learning<\/title>/, "server home uses the self-hosted name");
  assert.match(home, /<meta name="description" content="Return Zero is an infinite canvas for learning\. Open a document, ask from selections, and branch your understanding\.\">/);
  assert.match(home, /<meta property="og:title" content="Return Zero — an infinite canvas for learning">/);
  assert.match(home, /<meta property="og:description" content="Open a document, ask from selections, and branch your understanding on an infinite canvas\.\">/);
  assert.match(home, /<meta name="twitter:title" content="Return Zero — an infinite canvas for learning">/);
  assert.match(home, /<meta name="twitter:description" content="Open a document, ask from selections, and branch your understanding on an infinite canvas\.\">/);
  const doc = await (await call(`/${seeded.hole_id}`)).text();
  assert.match(doc, /<title>Seeded \$&amp; \$1 \$\$ Rabbithole &lt;doc&gt; &amp; friends · Return Zero<\/title>/, "a document address preserves replacement metacharacters and user text");
  assert.match(doc, /<meta property="og:title" content="Seeded \$&amp; \$1 \$\$ Rabbithole &lt;doc&gt; &amp; friends">/);
  assert.match(doc, /<meta property="og:site_name" content="Return Zero">/);
  const description = /<meta property="og:description" content="([^"]*)">/.exec(doc)?.[1] || "";
  assert.ok(description.startsWith("The first paragraph says &quot;hello&quot;"), `og:description is the root's plain text: ${description}`);
  assert.ok(description.endsWith("…"), "long text is cut");
  assert.match(doc, /<meta name="twitter:title" content="Seeded \$&amp; \$1 \$\$ Rabbithole &lt;doc&gt; &amp; friends">/);
  assert.match(doc, /<meta name="twitter:description" content="The first paragraph says &quot;hello&quot;/);
  assert.equal((await call("/robots.txt")).status, 200);
  assert.match(await (await call("/robots.txt")).text(), /Disallow: \//);
  assert.equal((await call("/app.js")).status, 200);
  assert.equal((await call("/missing-file.js")).status, 404);
}

async function verifySaveRoundTripAndConflict(seeded) {
  const loaded = await (await call(`/api/holes/${seeded.hole_id}`)).json();
  const base = loaded.updated_at;
  const edited = { ...loaded, title: "Edited title" };
  const saved = await call(`/api/holes/${seeded.hole_id}`, {
    method: "PUT",
    headers: { ...admin, "Content-Type": "application/json", "X-Rabbithole-Base-Revision": base },
    body: JSON.stringify(edited),
  });
  assert.equal(saved.status, 200, await saved.clone().text());
  const { updated_at: next } = await saved.json();
  assert.notEqual(next, base, "a save moves the revision");
  const reloaded = await (await call(`/api/holes/${seeded.hole_id}`)).json();
  assert.equal(reloaded.title, "Edited title", "save/load round trip");
  assert.equal(reloaded.updated_at, next);

  const stale = await call(`/api/holes/${seeded.hole_id}`, {
    method: "PUT",
    headers: { ...admin, "Content-Type": "application/json", "X-Rabbithole-Base-Revision": base },
    body: JSON.stringify({ ...loaded, title: "Stale overwrite" }),
  });
  assert.equal(stale.status, 409, "a save from an outdated copy is refused");
  assert.equal((await stale.json()).error.message, "This document changed elsewhere. Reload to get the latest.");
  const staleDelete = await call(`/api/holes/${seeded.hole_id}`, {
    method: "DELETE", headers: { ...admin, "X-Rabbithole-Base-Revision": base },
  });
  assert.equal(staleDelete.status, 409, "do not delete a document changed during attachment backup");
  assert.equal((await (await call(`/api/holes/${seeded.hole_id}`)).json()).title, "Edited title", "nothing was overwritten");

  const fresh = buildHole({ title: "Created by admin", markdown: "Body." });
  const created = await call(`/api/holes/${fresh.hole_id}`, { method: "PUT", headers: admin, body: JSON.stringify(fresh) });
  assert.equal(created.status, 200, "a new document needs no base revision");
  const again = await call(`/api/holes/${fresh.hole_id}`, { method: "PUT", headers: admin, body: JSON.stringify(fresh) });
  assert.equal(again.status, 409, "an existing document is never written without its revision");
  assert.equal((await call(`/api/holes/${fresh.hole_id}/view`, { method: "PUT", headers: admin, body: JSON.stringify({ view_state: null }) })).status, 204);
  assert.equal((await call(`/api/holes/${fresh.hole_id}`, { method: "DELETE", headers: admin })).status, 204);
  assert.equal((await call(`/api/holes/${fresh.hole_id}`)).status, 404);
}

async function verifyAssets(seeded) {
  const bytes = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);
  assert.equal((await call(`/api/holes/${seeded.hole_id}/assets/paste-one.png`, { method: "PUT", headers: admin, body: bytes })).status, 204);
  assert.deepEqual(await (await call(`/api/holes/${seeded.hole_id}/assets`)).json(), ["paste-one.png"]);
  const asset = await call(`/api/holes/${seeded.hole_id}/assets/paste-one.png`);
  assert.equal(asset.headers.get("content-type"), "image/png");
  assert.equal(asset.headers.get("content-security-policy"), null);
  assert.deepEqual(new Uint8Array(await asset.arrayBuffer()), bytes, "assets round-trip byte for byte");
  const dir = `/api/holes/${seeded.hole_id}/assets`;
  const path = dir + "/paste-one.png";
  const versions = async () => (await call(dir + "?versions=1")).json();
  const listing = await versions();
  assert.equal(listing[0].name, "paste-one.png");
  const version = listing[0].version;
  assert.match(version, /^.+$/);
  const revalidate = "private, max-age=0, must-revalidate";
  const immutable = "private, max-age=31536000, immutable";
  assert.equal(asset.headers.get("cache-control"), revalidate);
  const tagged = path + "?v=" + encodeURIComponent(version);
  const cached = await call(tagged);
  assert.equal(cached.headers.get("cache-control"), immutable);
  const etag = cached.headers.get("etag");
  assert.ok(etag);
  assert.equal(asset.headers.get("etag"), etag);
  const conditional = { headers: { "If-None-Match": etag } };
  const unchanged = await call(tagged, conditional);
  assert.equal(unchanged.status, 304);
  assert.equal(unchanged.headers.get("etag"), etag);
  assert.equal(unchanged.headers.get("cache-control"), immutable);
  assert.equal(await unchanged.text(), "");
  assert.equal((await call(path, conditional)).status, 304);
  assert.equal((await call(path, { method: "DELETE", headers: admin })).status, 204);
  const replacement = bytes.slice().reverse();
  assert.equal((await call(path, { method: "PUT", headers: admin, body: replacement })).status, 204);
  assert.notEqual((await versions())[0].version, version);
  const changed = await call(tagged, conditional);
  assert.equal(changed.status, 200);
  assert.equal(changed.headers.get("cache-control"), revalidate);
  assert.notEqual(changed.headers.get("etag"), etag);
  assert.deepEqual(new Uint8Array(await changed.arrayBuffer()), replacement);
  assert.equal((await call(`/api/holes/${seeded.hole_id}/assets/../x.png`)).status, 404);
  assert.equal((await call(`/api/holes/${seeded.hole_id}/assets/Bad.exe`, { method: "PUT", headers: admin, body: bytes })).status, 400);

  const staging = await (await call("/api/staging", { method: "POST", headers: admin })).json();
  assert.match(staging.ingest_id, /^ingest-/);
  assert.equal((await call(`/api/staging/${staging.ingest_id}/page-1.png`, { method: "PUT", headers: admin, body: bytes })).status, 204);
  const adopted = await (await call(`/api/staging/${staging.ingest_id}/adopt`, { method: "POST", headers: admin, body: JSON.stringify({ hole_id: seeded.hole_id }) })).json();
  assert.deepEqual(adopted, ["page-1.png"]);
  assert.equal((await call(`/api/holes/${seeded.hole_id}/assets/paste-one.png`, { method: "DELETE", headers: admin })).status, 204);
  assert.deepEqual(await (await call(`/api/holes/${seeded.hole_id}/assets`)).json(), ["page-1.png"]);
  for (const [name, type, policy] of [["figure.svg", "image/svg+xml", sandboxCsp], ["source.pdf", "application/pdf", null]]) {
    await host.storage.putAsset(seeded.hole_id, name, bytes);
    const response = await call(`/api/holes/${seeded.hole_id}/assets/${name}`);
    assert.equal(response.headers.get("content-type"), type);
    assert.equal(response.headers.get("content-security-policy"), policy);
    const validated = await call(dir + "/" + name, { headers: { "If-None-Match": response.headers.get("etag") } });
    assert.equal(validated.status, 304);
    assert.equal(validated.headers.get("content-security-policy"), policy);
  }
  // Prefixes only: size discovery must not require a decoder or the image body.
  const jpeg = "ffd8ffe1002245786966000049492a0008000000010012010300010000000600000000000000ffc0000b080014002801011100ffda0008010100003f00";
  for (const [name, hex] of [
    ["wide.gif", "47494638396128001400800000"],
    ["wide.png", "89504e470d0a1a0a0000000d4948445200000028000000140806000000"],
    ["wide.webp", "524946461600000057454250565038580a0000000000000027000013000000"],
    ["lossless.webp", "5249464612000000574542505650384c060000002f27c0040000"],
    ["lossy.webp", "524946461800000057454250565038200c0000001000009d012a280014000000"],
    ["rotated.jpg", jpeg], ["normal.jpeg", jpeg.replace("06000000", "01000000")],
    ["broken.jpg", jpeg.slice(0, 44)],
  ]) await host.storage.putAsset(seeded.hole_id, name, Buffer.from(hex, "hex"));
  const sizes = await versions();
  for (const { name, width, height } of sizes) {
    if (name === "rotated.jpg") assert.deepEqual([width, height], [20, 40]);
    else if (/^(wide|lossy|lossless|normal)\./.test(name)) assert.deepEqual([width, height], [40, 20], name);
    else assert.deepEqual([width, height], [undefined, undefined], name);
  }
  assert.deepEqual(await versions(), sizes);
  const shared = buildHole({ title: "Shared sketch", markdown: "Root", branches: [
    { note: true, title: "Drawing", markdown: "![Drawing](asset:paste-abc.png)" },
  ] });
  const docPath = `/api/holes/${shared.hole_id}`;
  const assetPath = docPath + "/assets/paste-abc.png";
  const put = (revision) => call(docPath, { method: "PUT", headers: { ...admin, "X-Rabbithole-Base-Revision": revision }, body: JSON.stringify(shared) });
  const revision = async response => {
    assert.equal(response.status, 200);
    return (await response.json()).updated_at;
  };
  const original = await revision(await put(""));
  assert.equal((await call(assetPath, { method: "PUT", headers: admin, body: bytes })).status, 204);
  shared.nodes.push({ ...shared.nodes[1], id: "backup" });
  const newer = await revision(await put(original));
  assert.equal((await call(assetPath, { method: "DELETE", headers: admin })).status, 204);
  shared.nodes.splice(1, 1);
  assert.equal((await put(original)).status, 409);
  assert.deepEqual(new Uint8Array(await (await call(assetPath)).arrayBuffer()), bytes, "stale cleanup cannot destroy a committed image");
  const last = await revision(await put(newer));
  assert.equal((await call(assetPath)).status, 200, "one remaining reference keeps the image");
  shared.nodes.pop();
  await revision(await put(last));
  assert.equal((await call(assetPath)).status, 404, "last card removed successfully");
  assert.equal((await call(docPath, { method: "DELETE", headers: admin })).status, 204);

  const second = await (await call("/api/staging", { method: "POST", headers: admin })).json();
  assert.equal((await call(`/api/staging/${second.ingest_id}`, { method: "DELETE", headers: admin })).status, 204);
}

async function verifyModelProxy() {
  upstream.streams.push(["Hello", " from", " upstream"]);
  const response = await call("/api/llm/chat/completions", {
    method: "POST",
    headers: { ...admin, "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify({ model: TEST_MODEL, messages: [{ role: "user", content: "hi" }], stream: true }),
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") || "", /text\/event-stream/);
  // Streams: the first event arrives before the upstream has finished.
  const reader = /** @type {ReadableStream<Uint8Array>} */ (response.body).getReader();
  const decoder = new TextDecoder();
  const first = await reader.read();
  const firstText = decoder.decode(first.value);
  assert.ok(firstText.includes("Hello") && !firstText.includes("[DONE]"), "the body streams through chunk by chunk");
  let rest = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    rest += decoder.decode(value, { stream: true });
  }
  assert.match(firstText + rest, /upstream[\s\S]*\[DONE\]/, "the upstream body arrives unchanged");

  const seen = upstream.calls.at(-1);
  assert.ok(seen, "the mock upstream was called");
  assert.equal(seen.headers.authorization, `Bearer ${TEST_LLM_KEY}`, "the upstream sees only the server's provider key");
  assert.ok(!JSON.stringify(seen.headers).includes(TEST_ADMIN_KEY), "the admin key never reaches the upstream");
  assert.ok(!JSON.stringify(seen.body).includes(TEST_ADMIN_KEY));
  assert.equal(seen.url, "/v1/chat/completions");
  assert.equal(seen.body.model, TEST_MODEL);

  const transcribe = await call("/api/llm/chat/completions", { method: "POST", headers: admin, body: JSON.stringify({ model: TEST_TRANSCRIBE_MODEL, messages: [] }) });
  assert.equal(transcribe.status, 200, "the transcription model is allowed");
  await transcribe.text();

  const before = upstream.calls.length;
  const wrongModel = await call("/api/llm/chat/completions", { method: "POST", headers: admin, body: JSON.stringify({ model: "someone/else", messages: [] }) });
  assert.equal(wrongModel.status, 400, "only the configured models are served");
  assert.equal(upstream.calls.length, before);
  const status = await (await call("/api/status", { headers: admin })).json();
  assert.equal(status.usage.used, 2, "accepted calls count; refused ones do not");
}

async function verifyDailyCapPersists() {
  // Limit is 3 and 2 are used: one more is accepted, then the cap holds.
  const third = await call("/api/llm/chat/completions", { method: "POST", headers: admin, body: JSON.stringify({ model: TEST_MODEL, messages: [] }) });
  assert.equal(third.status, 200);
  await third.text();
  const before = upstream.calls.length;
  const over = await call("/api/llm/chat/completions", { method: "POST", headers: admin, body: JSON.stringify({ model: TEST_MODEL, messages: [] }) });
  assert.equal(over.status, 429, "limit + 1 is refused");
  const message = (await over.json()).error.message;
  assert.match(message, /Daily model-call limit reached \(3\/3\)/);
  assert.equal(upstream.calls.length, before, "the refused call never reaches the upstream");

  // A restarted handler on the same data dir remembers today's count.
  await host.close();
  host = await startServerHost({ dataDir, env: { LLM_BASE_URL: upstream.baseUrl, DAILY_LLM_LIMIT: "3" } });
  const status = await (await call("/api/status", { headers: admin })).json();
  assert.equal(status.usage.used, 3, "the count survives a restart");
  assert.equal(status.usage.limit, 3);
  assert.ok(Date.parse(status.usage.resets_at) > Date.now(), "the next reset is in the future");
  const afterRestart = await call("/api/llm/chat/completions", { method: "POST", headers: admin, body: JSON.stringify({ model: TEST_MODEL, messages: [] }) });
  assert.equal(afterRestart.status, 429, "the cap still holds after the restart");
  await afterRestart.text();

  // A new day in USAGE_TZ starts from zero.
  await host.close();
  const tomorrow = Date.now() + 26 * 60 * 60 * 1000;
  host = await startServerHost({ dataDir, env: { LLM_BASE_URL: upstream.baseUrl, DAILY_LLM_LIMIT: "3" }, now: () => tomorrow });
  assert.equal((await (await call("/api/status", { headers: admin })).json()).usage.used, 0, "the counter resets at the day boundary");
  await host.close();
  host = await startServerHost({ dataDir, env: { LLM_BASE_URL: upstream.baseUrl, DAILY_LLM_LIMIT: "3" } });
}

async function verifyUnlockAndThrottle() {
  const unlock = (key, ip = "203.0.113.7") => call("/api/unlock", { method: "POST", headers: { "CF-Connecting-IP": ip }, body: JSON.stringify({ key }) });
  assert.equal((await unlock(TEST_ADMIN_KEY)).status, 204, "the right key unlocks");
  assert.equal((await unlock("not-the-key-at-all")).status, 401, "a wrong key is refused");
  for (let attempt = 2; attempt <= 4; attempt += 1) assert.equal((await unlock(`wrong-${attempt}-xxxxxxxx`)).status, 401);
  // A wrong key on any endpoint counts too: this is the fifth.
  const wrongBearer = await call("/api/holes", { headers: { Authorization: "Bearer wrong-five-xxxxxxxx", "CF-Connecting-IP": "203.0.113.7" } });
  assert.equal(wrongBearer.status, 200, "a read still works, the wrong key is merely counted");
  const blocked = await unlock(TEST_ADMIN_KEY);
  assert.equal(blocked.status, 429, "after 5 wrong keys the IP waits, even with the right key");
  assert.ok(Number(blocked.headers.get("retry-after")) > 0, "Retry-After tells it how long");
  assert.equal((await unlock(TEST_ADMIN_KEY, "203.0.113.8")).status, 204, "other clients are unaffected");
  assert.equal((await call("/api/holes", { headers: { "CF-Connecting-IP": "203.0.113.7" } })).status, 200, "the blocked IP can still read as a visitor");
}

async function verifyPinnedAddresses() {
  const counts = new Map();
  const resolveHost = async (host) => {
    const count = (counts.get(host) || 0) + 1;
    counts.set(host, count);
    return count === 1 ? ["203.0.113.5", "2001:db8::5"] : ["127.0.0.1"];
  };
  const connections = [];
  const fetchPage = createPageFetcher({
    resolveHost,
    upstreamFetch: async (url, init, addresses) => {
      const host = new URL(url).hostname;
      connections.push(addresses || await resolveHost(host));
      if (host === "redirect.test") return Response.redirect("https://article.test/page");
      if (host === "image.test") return new Response("fixture", { headers: { "Content-Type": "image/png" } });
      return new Response("ok");
    },
  });
  for (const url of ["https://direct.test/", "https://redirect.test/"]) {
    assert.equal(await (await fetchPage(url)).text(), "ok");
  }
  const read = createSourceReader({ fetchPage, storage: host.storage });
  const article = await read({ url: new URL("https://article.test/page"), original: { title: "Article", text: "![photo](https://image.test/photo.png)" } });
  assert.equal(article.markdown, "![photo](asset:web-image-001.png)");
  await host.storage.discardStaging(article.ingestId);
  assert.equal(connections.length, 4);
  for (const addresses of connections) assert.deepEqual(addresses, ["203.0.113.5", "2001:db8::5"]);
  await assert.rejects(fetchPage("https://direct.test/again"), { code: "blocked_address" });
}

/** The fetcher alone, with a scripted upstream and resolver: no network. */
async function verifyPageFetchRules() {
  for (const address of ["127.0.0.1", "10.0.0.8", "172.20.1.1", "192.168.0.1", "169.254.169.254", "100.64.1.1", "100.100.100.200", "0.0.0.0", "::1", "fe80::1", "fd00:ec2::254", "::ffff:127.0.0.1"]) {
    assert.equal(isBlockedAddress(address), true, `${address} is refused`);
  }
  for (const address of ["192.0.0.192", "192.0.0.255", "64:ff9b::7f00:1", "64:ff9b::192.0.0.192", "64:ff9b:1:ffff::1", "2002:7f00:1::", "2002:a00:1::"]) {
    assert.equal(isBlockedAddress(address), true, `${address} is refused`);
  }
  for (const address of ["93.184.216.34", "8.8.8.8", "2606:4700::1111", "198.18.0.1", "198.19.255.254", "192.0.1.1", "64:ff9b::808:808", "2002:808:808::"]) {
    assert.equal(isBlockedAddress(address), false, `${address} is public`);
  }

  const dns = { "raw.githubusercontent.com": ["93.184.216.34"], "public.test": ["93.184.216.34"], "inside.test": ["10.1.2.3"], "mixed.test": ["93.184.216.34", "192.168.1.9"] };
  /** @type {Array<{ url: string, headers: Headers }>} */
  const seen = [];
  /** @type {Record<string, () => Response>} */
  const routes = {
    "https://public.test/article": () => new Response("<html>ok</html>", { headers: { "Content-Type": "text/html; charset=gbk" } }),
    "https://public.test/to-inside": () => new Response(null, { status: 302, headers: { Location: "https://inside.test/secret" } }),
    "https://public.test/to-loopback": () => new Response(null, { status: 301, headers: { Location: "http://127.0.0.1:9/" } }),
    "https://public.test/hop": () => new Response(null, { status: 302, headers: { Location: "/article" } }),
    "https://public.test/missing": () => new Response("nope", { status: 404 }),
    "https://public.test/huge": () => new Response("x", { headers: { "Content-Length": String(26 * 1024 * 1024), "Content-Type": "text/html" } }),
  };
  let loop = 0;
  const fetchPage = createPageFetcher({
    resolveHost: async (host) => /** @type {Record<string, string[]>} */ (dns)[host] || [],
    upstreamFetch: /** @type {any} */ (async (url, init) => {
      seen.push({ url, headers: new Headers(init.headers) });
      if (url.startsWith("https://raw.githubusercontent.com/")) return new Response("import { zoom }", { status: 206 });
      if (url.startsWith("https://public.test/loop")) return new Response(null, { status: 302, headers: { Location: `/loop${++loop}` } });
      if (url === "https://public.test/slow") {
        return new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted"))));
      }
      const route = routes[url];
      if (!route) throw new Error(`unexpected ${url}`);
      return route();
    }),
    timeoutMs: 200,
  });
  const fails = async (url, status, code) => {
    await assert.rejects(fetchPage(url), (/** @type {any} */ error) => error.status === status && error.code === code, `${url} → ${status} ${code}`);
  };

  const ok = await fetchPage("https://public.test/hop");
  assert.equal(await ok.text(), "<html>ok</html>");
  assert.equal(ok.headers.get("content-type"), "text/html; charset=gbk", "the upstream content type is kept");
  assert.equal(ok.headers.get("x-rabbithole-final-url"), "https://public.test/article", "the final address after redirects");
  const sent = seen.at(-1)?.headers;
  assert.match(sent?.get("user-agent") || "", /Mozilla\/5\.0 .*Chrome\//, "a browser-like User-Agent");
  assert.equal(sent?.get("accept-language"), "zh-CN,zh;q=0.9,en;q=0.8");
  assert.equal(sent?.get("range"), null);
  const header = await fetchPage(`https://raw.githubusercontent.com/example/demo/${"ac".repeat(20)}/src/a.js`, { githubHeader: true });
  assert.equal(await header.text(), "import { zoom }");
  assert.equal(seen.at(-1)?.headers.get("range"), "bytes=0-2047");
  await assert.rejects(fetchPage("https://public.test/article", { githubHeader: true }), /pinned GitHub/);

  await fails("https://inside.test/secret", 403, "blocked_address");
  await fails("https://mixed.test/", 403, "blocked_address");
  await fails("https://public.test/to-inside", 403, "blocked_address");
  await fails("https://public.test/to-loopback", 403, "blocked_address");
  await fails("http://localhost:8080/", 403, "blocked_address");
  await fails("http://[::1]/", 403, "blocked_address");
  await fails("http://169.254.169.254/latest/meta-data/", 403, "blocked_address");
  await fails("ftp://public.test/file", 400, "bad_url");
  await fails("https://public.test/loop", 502, "too_many_redirects");
  assert.equal(loop, 6, "five redirects are followed, the sixth is refused");
  await fails("https://public.test/missing", 502, "upstream_status");
  await assert.rejects(fetchPage("https://public.test/missing"), (/** @type {any} */ error) => error.headers["X-Rabbithole-Upstream-Status"] === "404");
  await fails("https://public.test/huge", 413, "too_large");
  await fails("https://public.test/slow", 504, "timeout");
}

/** GET /api/fetch end to end against a local fixture site. */
async function verifyPageFetchEndpoint() {
  /** @type {Array<[string, string, (text: string) => Buffer]>} */
  const compressed = [
    ["gzip", "gzip", gzipSync], ["deflate", "deflate", deflateSync], ["br", "br", brotliCompressSync],
    ["raw", "deflate", deflateRawSync], ["truncated", "gzip", (text) => gzipSync(text).subarray(0, -8)],
  ];
  const site = http.createServer((req, res) => {
    if (req.url === "/slow") return;
    if (req.url === "/huge") {
      res.writeHead(200, { "Content-Encoding": "gzip" });
      res.end(gzipSync(Buffer.alloc(25 * 1024 * 1024 + 1)));
      return;
    }
    for (const [route, encoding, compress] of compressed) {
      if (req.url !== "/" + route) continue;
      res.writeHead(200, { "Content-Encoding": encoding });
      res.end(compress(req.headers.host));
      return;
    }
    if (req.url === "/moved") {
      res.writeHead(302, { Location: "/article" });
      res.end();
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end("<html><body><article><p>Fixture article</p></article></body></html>");
  });
  await new Promise((resolve) => site.listen(0, "127.0.0.1", () => resolve(undefined)));
  const siteUrl = `http://127.0.0.1:${/** @type {import("node:net").AddressInfo} */ (site.address()).port}`;
  const target = encodeURIComponent(`${siteUrl}/moved`);
  try {
    // Only the IPv4 fixture listens. A second DNS lookup of this name cannot work.
    const fixture = siteUrl.replace("127.0.0.1", "fixture.invalid");
    for (const [route] of compressed) {
      const response = await pageTransport(fixture + "/" + route, {}, ["::1", "127.0.0.1"]);
      assert.equal(await response.text(), new URL(fixture).host);
    }
    const fetchPage = createPageFetcher({ upstreamFetch: pageTransport, allowPrivateAddresses: true });
    const huge = await fetchPage(siteUrl + "/huge");
    await assert.rejects(huge.arrayBuffer(), /larger than 25 MB/);
    const controller = new AbortController();
    const pending = fetchPage(siteUrl + "/slow", { signal: controller.signal });
    setTimeout(() => controller.abort(), 20);
    await assert.rejects(pending, { status: 499, code: "cancelled" });
    const short = createPageFetcher({ upstreamFetch: pageTransport, allowPrivateAddresses: true, timeoutMs: 50 });
    await assert.rejects(short(siteUrl + "/slow"), { status: 504, code: "timeout" });

    const visitor = await call(`/api/fetch?url=${target}`);
    assert.equal(visitor.status, 401, "visitors can't fetch pages");
    await visitor.text();
    const refused = await call(`/api/fetch?url=${target}`, { headers: admin });
    assert.equal(refused.status, 403, "loopback is refused by default");
    assert.equal((await refused.json()).error.code, "blocked_address");

    // The test-only override lets a fixture site on 127.0.0.1 through.
    const open = await startServerHost({ env: { LLM_BASE_URL: upstream.baseUrl, FETCH_ALLOW_PRIVATE_ADDRESSES: "1" } });
    try {
      const fetched = await fetch(`${open.baseUrl}/api/fetch?url=${target}`, { headers: admin });
      assert.equal(fetched.status, 200);
      assert.match(fetched.headers.get("content-type") || "", /^text\/html/);
      assert.equal(fetched.headers.get("content-security-policy"), sandboxCsp);
      assert.equal(fetched.headers.get("x-rabbithole-final-url"), `${siteUrl}/article`);
      assert.match(await fetched.text(), /Fixture article/);
      const noUrl = await fetch(`${open.baseUrl}/api/fetch`, { headers: admin });
      assert.equal(noUrl.status, 400);
      await noUrl.text();
    } finally {
      await open.close();
    }
  } finally {
    await new Promise((resolve) => site.close(() => resolve(undefined)));
  }
}

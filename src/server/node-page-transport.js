import { once } from "node:events";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import { pipeline, Readable } from "node:stream";
import { constants, createBrotliDecompress, createGunzip, createInflate, createInflateRaw } from "node:zlib";

/** @param {string[]} addresses @returns {import("node:net").LookupFunction} */
function pinnedLookup(addresses) {
  const records = addresses.map((address) => ({ address, family: isIP(address) }));
  return (_host, options, done) => {
    if (options.all) done(null, records);
    else done(null, records[0].address, records[0].family);
  };
}

/** @param {http.IncomingMessage} response */
async function decodedBody(response) {
  const encoding = response.headers["content-encoding"]?.toLowerCase();
  // Match fetch's tolerance for missing trailers and raw HTTP deflate.
  const options = { finishFlush: constants.Z_SYNC_FLUSH };
  let decoder;
  if (encoding === "br") decoder = createBrotliDecompress({ finishFlush: constants.BROTLI_OPERATION_FLUSH });
  if (encoding === "gzip" || encoding === "x-gzip") decoder = createGunzip(options);
  if (encoding === "deflate") {
    if (!response.readableLength && !response.readableEnded) await once(response, "readable");
    const first = response.read(1);
    if (first) {
      response.unshift(first);
      decoder = (first[0] & 15) === 8 ? createInflate(options) : createInflateRaw(options);
    }
  }
  // pipeline propagates both upstream errors and downstream cancellation.
  const body = decoder ? pipeline(response, decoder, () => {}) : response;
  return /** @type {ReadableStream<Uint8Array>} */ (Readable.toWeb(body, { strategy: { highWaterMark: 1 } }));
}

/** @type {import("./fetch-page.js").PageTransport} */
export async function pageTransport(url, init, addresses) {
  const client = url.startsWith("https:") ? https : http;
  // A fresh agent cannot reuse another hop's socket. Let Node handle proxy
  // routing (including NO_PROXY); only direct connections use our lookup.
  /** @param {http.Agent} agent */
  const proxyOptions = (agent) => /** @type {http.Agent & {options: http.AgentOptions}} */ (agent).options.proxyEnv;
  let proxyEnv = proxyOptions(client.globalAgent) || proxyOptions(http.globalAgent);
  // Like fetch, use HTTP_PROXY for HTTPS when there is no separate proxy.
  if (proxyEnv && !proxyEnv.https_proxy && !proxyEnv.HTTPS_PROXY) {
    proxyEnv = { ...proxyEnv, HTTPS_PROXY: proxyEnv.http_proxy || proxyEnv.HTTP_PROXY };
  }
  const agent = new client.Agent({ proxyEnv });
  const headers = { "Accept-Encoding": "gzip, deflate, br", ...Object.fromEntries(new Headers(init.headers)) };
  const options = { headers, agent, signal: init.signal, autoSelectFamily: true,
    lookup: addresses ? pinnedLookup(addresses) : undefined };
  /** @type {http.IncomingMessage} */
  const response = await new Promise((resolve, reject) => {
    client.get(url, options, resolve).on("error", reject);
  });
  const status = response.statusCode;
  const resultHeaders = new Headers();
  for (const key of ["content-type", "content-length", "location"]) {
    const value = response.headers[key];
    if (typeof value === "string") resultHeaders.set(key, value);
  }
  if (status < 200 || status >= 300 || status === 204 || status === 205) {
    response.destroy();
    return new Response(null, { status, headers: resultHeaders });
  }
  return new Response(await decodedBody(response), { status, headers: resultHeaders });
}

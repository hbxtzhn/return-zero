import { capStream, isRedirect } from "../../workers/fetch-proxy/index.js";

/*
 * GET /api/fetch for the admin: the server fetches a web page (or image, or
 * PDF) the browser cannot reach across origins. Any public http(s) address is
 * allowed; addresses that point back into the host's own network are not —
 * loopback, private, link-local, CGNAT, and cloud metadata — checked on the
 * first hop and on every redirect.
 *
 * The Node host injects both resolution and a transport that connects only
 * to the checked addresses, without resolving the same name a second time.
 */

export const PAGE_FETCH_CAP_BYTES = 25 * 1024 * 1024;
export const PDF_FETCH_CAP_BYTES = 100 * 1024 * 1024;
export const PAGE_FETCH_TIMEOUT_MS = 20_000;
export const PAGE_FETCH_MAX_REDIRECTS = 5;
export const FINAL_URL_HEADER = "X-Rabbithole-Final-Url";
export const UPSTREAM_STATUS_HEADER = "X-Rabbithole-Upstream-Status";

const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const ACCEPT_LANGUAGE = "zh-CN,zh;q=0.9,en;q=0.8";
const ACCEPT = "text/html,application/xhtml+xml,application/xml;q=0.9,application/pdf;q=0.9,image/avif,image/webp,image/*;q=0.8,*/*;q=0.5";

export class PageFetchError extends Error {
  /** @param {number} status @param {string} message @param {string} code @param {Record<string, string>} [headers] */
  constructor(status, message, code, headers = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

/**
 * @typedef {(url: string, init: RequestInit, addresses?: string[]) => Promise<Response>} PageTransport
 */

/**
 * @param {{
 *   upstreamFetch?: PageTransport,
 *   resolveHost?: ((hostname: string) => Promise<string[]>) | null,
 *   allowPrivateAddresses?: boolean,
 *   timeoutMs?: number,
 * }} options
 */
export function createPageFetcher({ upstreamFetch = globalThis.fetch, resolveHost = null, allowPrivateAddresses = false, timeoutMs = PAGE_FETCH_TIMEOUT_MS } = {}) {
  /** @param {URL} url */
  async function assertPublic(url) {
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new PageFetchError(400, "Only http and https addresses can be fetched.", "bad_url");
    }
    if (url.username || url.password) throw new PageFetchError(400, "Addresses with credentials can't be fetched.", "bad_url");
    if (allowPrivateAddresses) return;
    const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    if (!host || host === "localhost" || host.endsWith(".localhost")) throw blocked();
    /** @type {string[]} */
    let addresses;
    if (parseIpv4(host) || host.includes(":")) addresses = [host];
    else if (resolveHost) {
      try {
        addresses = await resolveHost(host);
      } catch {
        throw new PageFetchError(502, `Couldn't find the site ${host}.`, "dns_failed");
      }
      if (!addresses.length) throw new PageFetchError(502, `Couldn't find the site ${host}.`, "dns_failed");
    } else addresses = [];
    if (addresses.some(isBlockedAddress)) throw blocked();
    return addresses;
  }

  /**
   * @param {string} rawUrl
   * @param {{ signal?: AbortSignal | null, githubHeader?: boolean }} [options]
   * @returns {Promise<Response>}
   */
  return async function fetchPage(rawUrl, { signal = null, githubHeader = false } = {}) {
    let target;
    try {
      target = new URL(String(rawUrl || ""));
    } catch {
      throw new PageFetchError(400, "That is not a valid address.", "bad_url");
    }
    const timeout = AbortSignal.timeout(timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let response;
    for (let hop = 0; ; hop += 1) {
      const addresses = await assertPublic(target);
      if (githubHeader && (target.origin !== "https://raw.githubusercontent.com" || !/^\/[\w-]+\/[\w.-]+\/[a-f0-9]{40}\//i.test(target.pathname))) {
        throw new PageFetchError(400, "Expected a pinned GitHub file.", "bad_url");
      }
      try {
        response = await upstreamFetch(target.href, {
          method: "GET",
          redirect: "manual",
          headers: { "User-Agent": USER_AGENT, "Accept-Language": ACCEPT_LANGUAGE, Accept: ACCEPT,
            ...(githubHeader ? { Range: "bytes=0-2047" } : {}) },
          signal: combined,
        }, addresses);
      } catch (error) {
        if (timeout.aborted) throw new PageFetchError(504, "The site took longer than 20 seconds to answer.", "timeout");
        if (signal?.aborted) throw new PageFetchError(499, "Cancelled.", "cancelled");
        throw new PageFetchError(502, `Couldn't reach ${target.hostname}.`, "unreachable");
      }
      if (!isRedirect(response.status)) break;
      await response.body?.cancel().catch(() => {});
      const location = response.headers.get("location");
      if (!location) throw new PageFetchError(502, "The site redirected without saying where.", "bad_redirect");
      if (hop >= PAGE_FETCH_MAX_REDIRECTS) throw new PageFetchError(502, "The site redirected too many times.", "too_many_redirects");
      try {
        target = new URL(location, target);
      } catch {
        throw new PageFetchError(502, "The site redirected to an invalid address.", "bad_redirect");
      }
    }

    /** @type {Record<string, string>} */
    const headers = {
      "Cache-Control": "no-store",
      [FINAL_URL_HEADER]: target.href,
      [UPSTREAM_STATUS_HEADER]: String(response.status),
    };
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new PageFetchError(502, `The site answered HTTP ${response.status}.`, "upstream_status", headers);
    }
    const contentType = response.headers.get("content-type") || "application/octet-stream";
    headers["Content-Type"] = contentType;
    const isPdf = /application\/pdf/i.test(contentType) || /\.pdf$/i.test(target.pathname);
    const cap = githubHeader ? 2048 : isPdf ? PDF_FETCH_CAP_BYTES : PAGE_FETCH_CAP_BYTES;
    const capMessage = `The page is larger than ${Math.round(cap / 1024 / 1024)} MB.`;
    const declared = Number(response.headers.get("content-length") || 0);
    if (Number.isFinite(declared) && declared > cap) {
      await response.body?.cancel().catch(() => {});
      throw new PageFetchError(413, capMessage, "too_large", headers);
    }
    if (!response.body) return new Response(null, { status: 200, headers });
    return new Response(capStream(response.body, cap, capMessage), { status: 200, headers });
  };
}

function blocked() {
  return new PageFetchError(403, "That address points into a private network, so the server won't fetch it.", "blocked_address");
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

/** @param {string} value @returns {number[] | null} Eight 16-bit groups. */
function parseIpv6(value) {
  let text = String(value).toLowerCase().replace(/%.*$/, "");
  const v4 = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text);
  if (v4) {
    const octets = parseIpv4(v4[1]);
    if (!octets) return null;
    const hex = (hi, lo) => ((hi << 8) | lo).toString(16);
    text = text.slice(0, -v4[1].length) + `${hex(octets[0], octets[1])}:${hex(octets[2], octets[3])}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const back = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  /** @param {string[]} list */
  const groups = (list) => list.map((part) => (/^[0-9a-f]{1,4}$/.test(part) ? parseInt(part, 16) : NaN));
  const a = groups(head);
  const b = groups(back);
  if ([...a, ...b].some((n) => Number.isNaN(n))) return null;
  if (halves.length === 1) return a.length === 8 ? a : null;
  const fill = 8 - a.length - b.length;
  if (fill < 0) return null;
  return [...a, ...Array(fill).fill(0), ...b];
}

/**
 * Loopback, private, link-local, CGNAT, "this network", multicast/reserved,
 * and cloud metadata addresses (169.254.169.254 sits in link-local,
 * 100.100.100.200 in CGNAT, fd00:ec2::254 in unique-local).
 * @param {string} address
 */
export function isBlockedAddress(address) {
  const v4 = parseIpv4(address);
  if (v4) return isBlockedIpv4(v4);
  const v6 = parseIpv6(address);
  if (!v6) return true; // unparseable: refuse rather than guess
  if (v6.every((n) => n === 0)) return true; // ::
  if (v6.slice(0, 7).every((n) => n === 0) && v6[7] === 1) return true; // ::1
  // 6to4 carries IPv4 immediately after the prefix; local NAT64 layouts vary.
  if (v6[0] === 0x2002) return isBlockedIpv4([v6[1] >> 8, v6[1] & 0xff, v6[2] >> 8, v6[2] & 0xff]);
  const nat64 = v6[0] === 0x64 && v6[1] === 0xff9b;
  if (nat64 && v6[2] === 1) return true;
  // IPv4-mapped, IPv4-compatible and well-known NAT64 all end in IPv4.
  if ((v6.slice(0, 5).every((n) => n === 0) && (v6[5] === 0xffff || v6[5] === 0)) ||
      (nat64 && v6.slice(2, 6).every((n) => n === 0))) {
    return isBlockedIpv4([v6[6] >> 8, v6[6] & 0xff, v6[7] >> 8, v6[7] & 0xff]);
  }
  if ((v6[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local
  if ((v6[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((v6[0] & 0xff00) === 0xff00) return true; // multicast
  return false;
}

/** @param {number[]} octets */
function isBlockedIpv4([a, b, c]) {
  if (a === 0) return true; // this network
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 169 && b === 254) return true; // link-local, cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && c === 0) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a >= 224) return true; // multicast, reserved, broadcast
  return false;
}

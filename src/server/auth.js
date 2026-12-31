/**
 * Admin-key checks. Deliberately minimal (owner's choice): one shared key,
 * compared in constant time, plus a per-IP throttle on wrong keys.
 */

const encoder = new TextEncoder();

/**
 * Constant-time with respect to the candidate's content: the loop always walks
 * the full expected key, and a length mismatch is folded into the result.
 * @param {string} candidate @param {string} expected
 */
export function keysMatch(candidate, expected) {
  const a = encoder.encode(String(candidate ?? ""));
  const b = encoder.encode(String(expected ?? ""));
  let diff = a.length ^ b.length;
  for (let index = 0; index < b.length; index += 1) {
    diff |= (a[index] ?? 0) ^ (b[index] ?? 0);
  }
  return diff === 0 && b.length > 0;
}

/** @param {Request} request */
export function bearerKey(request) {
  const header = request.headers.get("authorization") || "";
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : "";
}

export const THROTTLE_MAX_FAILURES = 5;
export const THROTTLE_WINDOW_MS = 10 * 60 * 1000;

/** @param {{ now: () => number, maxFailures?: number, windowMs?: number }} options */
export function createThrottle({ now, maxFailures = THROTTLE_MAX_FAILURES, windowMs = THROTTLE_WINDOW_MS }) {
  /** @type {Map<string, number[]>} */
  const failures = new Map();

  /** @param {string} ip */
  function recent(ip) {
    const cutoff = now() - windowMs;
    const list = (failures.get(ip) || []).filter((at) => at > cutoff);
    if (list.length) failures.set(ip, list);
    else failures.delete(ip);
    return list;
  }

  return {
    /** Seconds until this IP may try again, or 0 when it is not blocked. @param {string} ip */
    retryAfter(ip) {
      const list = recent(ip);
      if (list.length < maxFailures) return 0;
      const oldest = list[list.length - maxFailures] ?? now();
      return Math.max(1, Math.ceil((oldest + windowMs - now()) / 1000));
    },
    /** @param {string} ip */
    fail(ip) {
      const list = recent(ip);
      list.push(now());
      failures.set(ip, list);
      // Keep the map bounded on a long-lived process.
      if (failures.size > 10_000) {
        const first = failures.keys().next().value;
        if (first !== undefined) failures.delete(first);
      }
    },
  };
}

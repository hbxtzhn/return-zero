/**
 * The daily model-call counter. One count per accepted call, persisted through
 * the storage interface so it survives restarts; the day boundary is midnight
 * in the configured time zone.
 */

/** @param {number} at @param {string} timeZone */
function zonedParts(at, timeZone) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(at));
  /** @type {Record<string, number>} */
  const values = {};
  for (const part of parts) if (part.type !== "literal") values[part.type] = Number(part.value);
  return values;
}

/** @param {number} at @param {string} timeZone */
export function usageDay(at, timeZone) {
  const p = zonedParts(at, timeZone);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

/** The instant of the next local midnight. @param {number} at @param {string} timeZone */
export function nextResetAt(at, timeZone) {
  const p = zonedParts(at, timeZone);
  const localAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const offset = localAsUtc - Math.floor(at / 1000) * 1000;
  return new Date(Date.UTC(p.year, p.month - 1, p.day + 1) - offset).toISOString();
}

/**
 * @param {{ storage: { readUsage: () => Promise<any>, writeUsage: (usage: any) => Promise<void> }, limit: number, timeZone: string, now: () => number }} options
 */
export function createUsageCounter({ storage, limit, timeZone, now }) {
  /** @type {{ day: string, used: number } | null} */
  let state = null;
  let chain = Promise.resolve();

  async function current() {
    const day = usageDay(now(), timeZone);
    if (!state) {
      const stored = await storage.readUsage();
      state = stored && typeof stored.day === "string" && Number.isInteger(stored.used) ? { day: stored.day, used: stored.used } : { day, used: 0 };
    }
    if (state.day !== day) state = { day, used: 0 };
    return state;
  }

  /** @template T @param {() => Promise<T>} task @returns {Promise<T>} */
  function serial(task) {
    const run = chain.then(task, task);
    chain = run.then(() => {}, () => {});
    return run;
  }

  return {
    limit,
    timeZone,
    /** @returns {Promise<{ used: number, limit: number, resets_at: string }>} */
    snapshot() {
      return serial(async () => {
        const usage = await current();
        return { used: usage.used, limit, resets_at: nextResetAt(now(), timeZone) };
      });
    },
    /** Counts one call when under the cap. @returns {Promise<{ ok: boolean, used: number, limit: number, resets_at: string }>} */
    take() {
      return serial(async () => {
        const usage = await current();
        const resets_at = nextResetAt(now(), timeZone);
        if (usage.used >= limit) return { ok: false, used: usage.used, limit, resets_at };
        const next = { day: usage.day, used: usage.used + 1 };
        await storage.writeUsage(next);
        state = next;
        return { ok: true, used: next.used, limit, resets_at };
      });
    },
  };
}

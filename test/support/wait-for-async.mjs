import { setTimeout as delay } from "node:timers/promises";

/** Poll in Node so each browser predicate resolves before its value is tested. */
export async function waitForAsync(page, fn, arg, { timeout = 10000, polling = 50 } = {}) {
  let last;
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(
      `waitForAsync timed out after ${timeout}ms; last value: ${String(last)}; predicate: ${fn}`
    )), timeout);
  });
  try {
    for (;;) {
      try {
        last = await Promise.race([page.evaluate(fn, arg), deadline]);
        if (last) return last;
      } catch (error) {
        if (!/Execution context was destroyed|Cannot find context with specified id/.test(error.message)) throw error;
      }
      await Promise.race([delay(polling), deadline]);
    }
  } finally {
    clearTimeout(timer);
  }
}

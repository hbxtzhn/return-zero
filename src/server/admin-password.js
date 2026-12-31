import { createHmac, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";

/** @param {string} password @param {string} salt @returns {Promise<Buffer>} */
function derive(password, salt) {
  return new Promise((resolve, reject) => {
    scrypt(password, Buffer.from(salt, "hex"), 32, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 },
      (error, digest) => error ? reject(error) : resolve(digest));
  });
}

// A damaged password file must never reactivate the original deployment key.
function readRecord(file) {
  let text;
  try { text = readFileSync(file, "utf8"); }
  catch (error) {
    if (error.code === "ENOENT") return null;
    throw new Error("Cannot read the administrator password file.");
  }
  try {
    const record = JSON.parse(text);
    if (record.version === 1 && /^[a-f0-9]{32}$/.test(record.salt) && /^[a-f0-9]{64}$/.test(record.digest)) return record;
  } catch {}
  throw new Error("Invalid administrator password file. Restore it before starting the server.");
}

/** One administrator per server. Scrypt runs on login or rotation only. */
export function createAdminPassword(file, persist) {
  let record = readRecord(file);
  let busy = false;
  return {
    get configured() { return !!record; },
    // Browsers remember a bearer credential, never the chosen password. Changing
    // the password or deployment secret invalidates every previous credential.
    credential(bootstrap) {
      if (!record) return bootstrap;
      return createHmac("sha256", bootstrap).update(`return-zero-session-v1:${record.salt}:${record.digest}`).digest("base64url");
    },
    async verify(password) {
      if (!record || !password || password.length > 256) return false;
      if (busy) return null;
      busy = true;
      try {
        const digest = await derive(password, record.salt);
        return timingSafeEqual(digest, Buffer.from(record.digest, "hex"));
      } finally { busy = false; }
    },
    async change(password) {
      if (busy) return false;
      busy = true;
      try {
        const salt = randomBytes(16).toString("hex");
        const digest = (await derive(password, salt)).toString("hex");
        const next = { version: 1, salt, digest };
        await persist(file, next);
        record = next;
        return true;
      } finally { busy = false; }
    },
  };
}

import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { Readable } from "node:stream";

/**
 * Plain node:http <-> fetch Request/Response. Bodies stream both ways; when
 * the client goes away mid-response the request's AbortSignal fires, which
 * aborts an in-flight upstream model call.
 *
 * @param {(request: Request, info: { clientIp: string, localPort?: number }) => Promise<Response>} handler
 * @param {{ log?: (message: string) => void }} [options]
 */
export function createNodeServer(handler, { log = () => {} } = {}) {
  return http.createServer((req, res) => {
    void serve(req, res).catch((error) => {
      log(`adapter failure: ${error instanceof Error && error.stack ? error.stack : String(error)}`);
      if (!res.headersSent) res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      res.end();
    });
  });

  /** @param {import("node:http").IncomingMessage} req @param {import("node:http").ServerResponse} res */
  async function serve(req, res) {
    const controller = new AbortController();
    let finished = false;
    res.on("close", () => {
      if (!finished) controller.abort();
    });
    const host = req.headers.host || "localhost";
    const url = new URL(req.url || "/", `http://${host}`);
    /** @type {[string, string][]} */
    const headers = [];
    for (const [name, value] of Object.entries(req.headers)) {
      if (value === undefined) continue;
      if (Array.isArray(value)) for (const item of value) headers.push([name, item]);
      else headers.push([name, value]);
    }
    const method = (req.method || "GET").toUpperCase();
    const hasBody = method !== "GET" && method !== "HEAD";
    /** @type {RequestInit & { duplex?: string }} */
    const init = { method, headers, signal: controller.signal };
    if (hasBody) {
      init.body = /** @type {any} */ (Readable.toWeb(req));
      init.duplex = "half";
    }
    const request = new Request(url, init);
    const response = await handler(request, { clientIp: req.socket.remoteAddress || "", localPort: req.socket.localPort });

    /** @type {Record<string, string | string[]>} */
    const outHeaders = {};
    response.headers.forEach((value, name) => {
      outHeaders[name] = value;
    });
    res.writeHead(response.status, outHeaders);
    if (!response.body || method === "HEAD") {
      finished = true;
      res.end();
      return;
    }
    const reader = response.body.getReader();
    const onClose = () => { void reader.cancel().catch(() => {}); };
    res.once("close", onClose);
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!res.write(value)) await new Promise((resolve) => res.once("drain", resolve));
      }
      finished = true;
      res.end();
    } catch {
      res.destroy();
    } finally {
      res.off("close", onClose);
    }
  }
}

/**
 * Reads files under one directory, refusing anything that would resolve
 * outside it. Returns null for a missing file or a directory.
 * @param {string} rootDir
 */
export function createStaticFiles(rootDir) {
  const root = path.resolve(rootDir);
  return {
    /** @param {string} relative */
    async read(relative) {
      const file = path.resolve(root, relative);
      if (file !== root && !file.startsWith(root + path.sep)) return null;
      try {
        const stat = await fs.stat(file);
        if (!stat.isFile()) return null;
        return new Uint8Array(await fs.readFile(file));
      } catch {
        return null;
      }
    },
  };
}

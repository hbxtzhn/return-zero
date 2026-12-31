// Leave room for a 110-second link import to finish writing.
const STOP_DEADLINE_MS = 120_000;

/**
 * @param {import("node:http").Server} server
 * @param {(message: string) => void} log
 * @param {() => void} [exit]
 * @param {number} [deadlineMs]
 */
export function createShutdown(server, log, exit = () => process.exit(0), deadlineMs = STOP_DEADLINE_MS) {
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  let finished = false;
  function finish() {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    exit();
  }
  return () => {
    if (timer) return finish();
    log("Stopping; waiting for active requests.");
    timer = setTimeout(finish, deadlineMs);
    server.close(finish);
    server.closeIdleConnections();
    // A client can pipeline another request on a still-busy socket.
    server.removeAllListeners("request");
    server.on("request", (_req, res) => res.writeHead(503, { Connection: "close" }).end());
  };
}

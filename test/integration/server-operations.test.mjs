/** @protects Version reporting, shutdown, verified backups and deployment recovery. */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";

const root = await fs.mkdtemp(path.join(os.tmpdir(), "server-ops-"));
try {
  const version = (await fs.readFile("web/dist/version.txt", "utf8")).trim();
  assert.ok(version);
  const child = spawn(process.execPath, ["bin/web-server.js", "--local"], {
    env: { ...process.env, ADMIN_KEY: "", HOST: "127.0.0.1", PORT: "0", RABBITHOLE_DIR: root },
  });
  const closed = once(child, "close");
  try {
    let checked = false;
    for await (const line of createInterface({ input: child.stderr })) {
      const url = line.match(/listening on (\S+)/)?.[1];
      if (!url) continue;
      const status = await (await fetch(url + "/api/status")).json();
      assert.equal(status.version, version);
      checked = true;
      break;
    }
    assert.ok(checked);
  } finally {
    child.kill();
    const [code] = await closed;
    if (process.platform !== "win32") assert.equal(code, 0);
  }

  const { createShutdown } = await import("../../src/server/shutdown.js");
  for (const action of ["finish", "repeat", "deadline"]) {
    const server = http.createServer();
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const request = once(server, "request");
    const body = fetch("http://127.0.0.1:" + server.address().port).then(response => response.text());
    const [, response] = await request;
    const logs = [];
    let exits = 0;
    const stop = createShutdown(server, message => logs.push(message), () => exits++, action === "deadline" ? 20 : 5000);
    stop();
    assert.equal(server.listening, false);
    assert.equal(exits, 0);
    if (action === "repeat") stop();
    if (action === "deadline") await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(exits, action === "finish" ? 0 : 1);
    const done = once(server, "close");
    response.end("complete");
    assert.equal(await body, "complete");
    await done;
    assert.equal(logs.length, 1);
    assert.equal(exits, 1);
  }

  const gitBash = path.join(process.env.ProgramFiles || "", "Git/bin/bash.exe");
  const bash = process.platform === "win32" && await fs.stat(gitBash).catch(() => null) ? gitBash : "bash";
  const probe = spawnSync(bash, ["--version"]);
  if (probe.error?.code === "ENOENT") {
    console.log("Skipping server scripts: no bash");
  } else {
    assert.equal(probe.status, 0);
    const result = spawnSync(bash, ["test/integration/server-operations.sh", root], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stdout + result.stderr);
  }
} finally {
  await fs.rm(root, { recursive: true, force: true });
}

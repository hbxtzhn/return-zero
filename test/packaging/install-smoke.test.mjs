/** @protects install smoke capability contracts. */
/**
 * Pack/install/launch release smoke test.
 *
 * Kept out of `npm test`: it creates and installs a real npm artifact, so it is
 * slower and more sensitive to the local npm cache/network than the default
 * deterministic suite. CI runs it separately on every supported Node version.
 */
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import fs from "node:fs/promises";
import { statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const execFileAsync = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const TIMEOUT_MS = 15_000;
const WINDOWS = process.platform === "win32";

/**
 * npm on Windows is npm.cmd, which execFile cannot start without a shell. Run
 * npm's own JS entry under this Node instead (the one `npm test` reports, or
 * the copy bundled next to node.exe).
 * @param {string[]} args
 * @returns {[string, string[]]}
 */
function npmCommand(args) {
  if (!WINDOWS) return ["npm", args];
  const candidates = [
    process.env.npm_execpath,
    path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js"),
  ].filter((candidate) => candidate && /npm-cli\.c?js$/i.test(candidate));
  const entry = candidates.find((candidate) => {
    try {
      return statSync(candidate).isFile();
    } catch {
      return false;
    }
  });
  assert.ok(entry, "could not find npm-cli.js to run npm on Windows");
  return [process.execPath, [entry, ...args]];
}

/**
 * Installed bins are POSIX shell shims plus .cmd/.ps1 shims on Windows; the
 * .cmd shim cannot be spawned without a shell. On Windows assert the .cmd shim
 * exists and launch the JS file it points at (from the installed package.json
 * "bin" map) under this Node; elsewhere run the bin link itself.
 * @param {string} projectDir @param {string} name @param {string[]} args
 * @returns {Promise<[string, string[]]>}
 */
async function binCommand(projectDir, name, args) {
  const binPath = path.join(projectDir, "node_modules", ".bin", name);
  if (!WINDOWS) {
    await fs.access(binPath, fs.constants.X_OK);
    return [binPath, args];
  }
  await fs.access(`${binPath}.cmd`);
  const packageDir = path.join(projectDir, "node_modules", "@shlokkhemani", "rabbithole");
  const manifest = JSON.parse(await fs.readFile(path.join(packageDir, "package.json"), "utf8"));
  assert.ok(manifest.bin?.[name], `installed package.json does not declare bin ${name}`);
  return [process.execPath, [path.join(packageDir, manifest.bin[name]), ...args]];
}

async function filesBelow(relativeDir) {
  const absoluteDir = path.join(ROOT, relativeDir);
  const entries = await fs.readdir(absoluteDir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const relativePath = path.posix.join(relativeDir, entry.name);
    if (entry.isDirectory()) files.push(...(await filesBelow(relativePath)));
    else if (entry.isFile()) files.push(relativePath);
  }
  return files;
}

function withTimeout(promise, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out after ${TIMEOUT_MS}ms`)), TIMEOUT_MS);
    }),
  ]).finally(() => clearTimeout(timer));
}

function waitForExit(child) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve({ code: child.exitCode, signal: child.signalCode });
  }
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
}

async function waitForInitialize(child) {
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });

  const response = await withTimeout(
    new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (code, signal) => reject(new Error(
        `server exited before initialize response (code=${code}, signal=${signal}, stderr=${stderr})`
      )));
      child.stdout.on("data", () => {
        const lines = stdout.split("\n");
        if (lines.length < 2) return;
        try {
          resolve(JSON.parse(lines[0]));
        } catch (error) {
          reject(new Error(`stdout was not newline-delimited JSON: ${error.message}\n${stdout}`));
        }
      });
    }),
    "MCP initialize"
  );

  assert.equal(response.jsonrpc, "2.0");
  assert.equal(response.id, 1);
  assert.equal(typeof response.result?.protocolVersion, "string");
  assert.equal(response.result?.serverInfo?.name, "rabbithole");
  assert.equal(typeof response.result?.capabilities, "object");

  child.stdin.end();
  const exit = await withTimeout(waitForExit(child), "clean server shutdown").catch((error) => {
    child.kill("SIGTERM");
    throw error;
  });
  assert.deepEqual(exit, { code: 0, signal: null });

  const outputLines = stdout.trim().split("\n").filter(Boolean);
  assert.equal(outputLines.length, 1, `unexpected extra stdout: ${stdout}`);
  for (const line of outputLines) assert.doesNotThrow(() => JSON.parse(line));
  return response;
}

const temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "rabbithole-packaging-"));
let child;
try {
  const packDir = path.join(temporaryRoot, "pack");
  const projectDir = path.join(temporaryRoot, "project");
  const dataDir = path.join(temporaryRoot, "data");
  await Promise.all([
    fs.mkdir(packDir),
    fs.mkdir(projectDir),
    fs.mkdir(dataDir),
  ]);

  const { stdout: packOutput } = await execFileAsync(
    ...npmCommand(["pack", "--json", "--pack-destination", packDir]),
    { cwd: ROOT, maxBuffer: 10 * 1024 * 1024 }
  );
  const [packResult] = JSON.parse(packOutput);
  assert.ok(packResult?.filename, "npm pack did not report a tarball");
  const packedPaths = new Set(packResult.files.map((entry) => entry.path));
  const permittedPathPatterns = [
    /^bin\//,
    /^dist\//,
    /^src\//,
    /^README\.md$/,
    /^LICENSE$/,
    /^THIRD_PARTY_NOTICES\.md$/,
    /^package\.json$/,
  ];
  const unexpectedPaths = [...packedPaths].filter((packedPath) =>
    !permittedPathPatterns.some((pattern) => pattern.test(packedPath))
  );
  assert.deepEqual(unexpectedPaths, [], `tarball contains unexpected paths:\n${unexpectedPaths.join("\n")}`);
  const requiredPaths = [
    "package.json",
    "README.md",
    "LICENSE",
    "THIRD_PARTY_NOTICES.md",
    "bin/mcp-server.js",
    "bin/rabbithole.js",
    ...(await filesBelow("src/node")),
    ...(await filesBelow("src/core")),
    ...(await filesBelow("dist")),
  ];
  for (const requiredPath of requiredPaths) {
    assert.ok(packedPaths.has(requiredPath), `tarball is missing ${requiredPath}`);
  }

  await fs.writeFile(
    path.join(projectDir, "package.json"),
    `${JSON.stringify({ name: "rabbithole-packaging-smoke", private: true }, null, 2)}\n`
  );
  const tarball = path.join(packDir, packResult.filename);
  await execFileAsync(
    ...npmCommand(["install", "--ignore-scripts", "--prefer-offline", "--no-audit", "--no-fund", tarball]),
    { cwd: projectDir, maxBuffer: 10 * 1024 * 1024 }
  );

  const bin = (args) => binCommand(projectDir, "rabbithole-mcp", args);
  const cliBin = (args) => binCommand(projectDir, "rabbithole", args);

  const unknownResult = await execFileAsync(...await cliBin(["unknown"]), {
    cwd: projectDir,
  }).catch((error) => error);
  assert.equal(unknownResult.code, 1, "an unknown rabbithole subcommand must fail");
  assert.equal(unknownResult.stdout, "", "usage must not be written to stdout");
  assert.match(unknownResult.stderr, /^Usage: rabbithole /);

  child = spawn(...await cliBin([]), {
    cwd: projectDir,
    env: {
      ...process.env,
      RABBITHOLE_DIR: dataDir,
      RABBITHOLE_NO_BROWSER: "1",
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stdin.write(`${JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "packaging-smoke-no-args", version: "1.0.0" },
    },
  })}\n`);
  const noArgsInitialize = await waitForInitialize(child);
  process.stdout.write(`acceptance G ${JSON.stringify({
    jsonrpc: noArgsInitialize.jsonrpc,
    id: noArgsInitialize.id,
    protocolVersion: noArgsInitialize.result.protocolVersion,
    serverName: noArgsInitialize.result.serverInfo.name,
  })}\n`);
  child = undefined;

  child = spawn(...await bin([]), {
    cwd: projectDir,
    env: {
      ...process.env,
      RABBITHOLE_DIR: dataDir,
      RABBITHOLE_NO_BROWSER: "1",
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stdin.write(`${JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "packaging-smoke", version: "1.0.0" },
    },
  })}\n`);
  await waitForInitialize(child);
  child = undefined;

  child = spawn(...await cliBin(["mcp"]), {
    cwd: projectDir,
    env: {
      ...process.env,
      RABBITHOLE_DIR: dataDir,
      RABBITHOLE_NO_BROWSER: "1",
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stdin.write(`${JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "packaging-smoke-dispatcher", version: "1.0.0" },
    },
  })}\n`);
  await waitForInitialize(child);
  child = undefined;

  console.log(`ok packaging: asserted ${requiredPaths.length} paths, checked dispatcher default/usage/MCP, initialized rabbithole-mcp`);
} finally {
  if (child && child.exitCode === null && child.signalCode === null) {
    child.kill("SIGTERM");
    await withTimeout(waitForExit(child), "forced server shutdown").catch(() => child.kill("SIGKILL"));
  }
  await fs.rm(temporaryRoot, { recursive: true, force: true });
}

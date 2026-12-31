import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { warn } from "./logger.js";

/**
 * Opens a URL in the default browser. `open` on macOS, `start` on Windows,
 * `xdg-open` elsewhere.
 */
export function openBrowser(url) {
  if (process.env.RABBITHOLE_NO_BROWSER) {
    warn(`RABBITHOLE_NO_BROWSER set — not opening: ${url}`);
    return;
  }

  let cmd;
  let args;

  switch (process.platform) {
    case "darwin":
      cmd = "open";
      args = [url];
      break;
    case "win32":
      cmd = "cmd";
      args = ["/c", "start", "", url];
      break;
    default:
      cmd = "xdg-open";
      args = [url];
      break;
  }

  execFile(cmd, args, (err) => {
    if (err) {
      warn(`Failed to open browser: ${err.message}`);
      warn(`Please open manually: ${url}`);
    }
  });
}

export function resolveExecutable(name, override, env = process.env) {
  const requested = override || name;
  const bases = requested.includes(path.sep)
    ? [path.resolve(requested)]
    : String(env.PATH || "")
      .split(path.delimiter)
      .filter(Boolean)
      .map((directory) => path.join(directory, requested));
  const candidates = bases.flatMap((base) => withWindowsExtensions(base, env));

  for (const candidate of candidates) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return fs.realpathSync(candidate);
    } catch {
      // Keep searching PATH.
    }
  }
  return null;
}

/**
 * On Windows a bare name such as `codex` is installed as `codex.cmd` or
 * `codex.exe`, so try each PATHEXT extension instead. npm also drops an
 * extensionless POSIX shell shim beside the .cmd, which Windows cannot run, so
 * the bare name itself is never a candidate there. Other platforms keep the
 * exact name.
 */
function withWindowsExtensions(base, env) {
  if (process.platform !== "win32" || path.extname(base)) return [base];
  const extensions = String(env.PATHEXT || ".COM;.EXE;.BAT;.CMD")
    .split(";")
    .filter(Boolean);
  return extensions.map((extension) => `${base}${extension.toLowerCase()}`);
}

const NODE_SCRIPT = /\.(?:c|m)?js$/i;
const WINDOWS_BATCH = /\.(?:cmd|bat)$/i;
// cmd.exe metacharacters, escaped with ^ (same set cross-spawn uses).
const CMD_META = /([()\][%!^"`<>&|;, *?])/g;
const shellWrapped = new WeakSet();

/**
 * How to launch a resolved agent executable. macOS/Linux run it directly,
 * exactly as before. Windows cannot execute a `#!/usr/bin/env node` script, so
 * `.js`/`.mjs`/`.cjs` files run under this Node, and `.cmd`/`.bat` launchers
 * (npm installs `codex.cmd`) run through cmd.exe with every argument quoted.
 * @param {string} executable
 * @param {string[]} args
 * @returns {{command: string, args: string[], windowsVerbatimArguments?: boolean, shell: boolean}}
 */
export function executableCommand(executable, args = []) {
  if (process.platform !== "win32") return { command: executable, args, shell: false };
  if (NODE_SCRIPT.test(executable)) return { command: process.execPath, args: [executable, ...args], shell: false };
  if (!WINDOWS_BATCH.test(executable)) return { command: executable, args, shell: false };
  for (const arg of args) {
    if (/[\r\n\0]/.test(String(arg))) {
      throw Object.assign(new Error(`Cannot pass a multi-line argument to ${path.basename(executable)} through cmd.exe`), { code: "EINVAL" });
    }
  }
  // The batch file re-expands %*, so arguments need cmd escaping twice.
  const line = [
    path.normalize(executable).replace(CMD_META, "^$1"),
    ...args.map((arg) => quoteBatchArgument(arg)),
  ].join(" ");
  return {
    command: process.env.ComSpec || process.env.COMSPEC || "cmd.exe",
    args: ["/d", "/s", "/c", `"${line}"`],
    windowsVerbatimArguments: true,
    shell: true,
  };
}

function quoteBatchArgument(value) {
  let arg = String(value);
  // Backslashes before a quote (or the closing quote) double; quotes escape.
  arg = arg.replace(/(\\*)"/g, '$1$1\\"');
  arg = arg.replace(/(\\*)$/, "$1$1");
  return `"${arg}"`.replace(CMD_META, "^$1").replace(CMD_META, "^$1");
}

/** `spawn` for an agent executable; see executableCommand. */
export function spawnExecutable(executable, args, options = {}) {
  const launch = executableCommand(executable, args);
  const child = spawn(launch.command, launch.args, {
    ...options,
    ...(launch.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
  });
  if (launch.shell) shellWrapped.add(child);
  return child;
}

/** `execFile` for an agent executable; see executableCommand. */
export function execFileExecutable(executable, args, options, callback) {
  const launch = executableCommand(executable, args);
  const child = execFile(launch.command, launch.args, {
    ...options,
    ...(launch.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
  }, callback);
  if (launch.shell) shellWrapped.add(child);
  return child;
}

export function terminateChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  if (shellWrapped.has(child) && child.pid) {
    // Killing cmd.exe would orphan the agent it started; end the whole tree.
    execFile("taskkill", ["/pid", String(child.pid), "/T", "/F"], () => {});
    return;
  }
  child.kill("SIGTERM");
  const timer = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }, 1000);
  timer.unref?.();
}

export function parseJsonOutput(text) {
  const trimmed = String(text || "").trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    for (const line of trimmed.split(/\r?\n/).reverse()) {
      try {
        return JSON.parse(line);
      } catch {
        // Some CLIs include a harmless non-JSON line before their JSON result.
      }
    }
  }
  return null;
}

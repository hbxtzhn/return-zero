#!/usr/bin/env node
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

function usage() {
  process.stderr.write("Usage: rabbithole <mcp | --version>\n");
}

const [command, ...args] = process.argv.slice(2);
if (!command) {
  await import("../src/node/mcp/server.js");
} else if ((command === "--version" || command === "-v") && args.length === 0) {
  // package.json is the single source of truth for the release version.
  process.stdout.write(`${require("../package.json").version}\n`);
} else if (command === "mcp" && args.length === 0) {
  await import("../src/node/mcp/server.js");
} else {
  usage();
  process.exitCode = 1;
}

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const missingPaths = await scanDocumentPaths();
if (missingPaths.length) {
  process.stderr.write(`Document paths do not exist:\n${missingPaths.map((entry) => `- ${entry}`).join("\n")}\n`);
  process.exit(1);
}

async function scanDocumentPaths() {
  const docs = ["README.md", "AGENTS.md", "CONTRIBUTING.md", ...await filesUnder("docs", (name) => name.endsWith(".md"))];
  const missing = [];
  for (const document of docs) {
    const source = await fs.readFile(path.join(root, document), "utf8");
    for (const candidate of documentedPaths(source)) {
      const normalized = candidate.replace(/^\.\//, "").replace(/:(?:L)?\d+(?:-\d+)?$/, "").replace(/[),.;:]$/, "");
      if (!normalized || normalized.includes("*") || normalized.includes("{") || normalized.includes("<")) continue;
      if (!await exists(path.resolve(root, normalized))) missing.push(`${document}: \`${candidate}\``);
    }
    for (const [, link] of source.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^(?:[a-z]+:|#)/i.test(link)) continue;
      const target = decodeURI(link.split("#")[0]);
      if (!await exists(path.resolve(root, path.dirname(document), target))) missing.push(`${document}: ${link}`);
    }
  }
  return [...new Set(missing)].sort();
}

function documentedPaths(source) {
  const known = /^(?:\.\.?\/|src\/|test\/|scripts\/|docs\/|dist\/|web\/|website\/|workers\/|bin\/|policy\/|\.github\/|package\.json(?:$|:)|README\.md(?:$|:)|AGENTS\.md(?:$|:)|CONTRIBUTING\.md(?:$|:)|LICENSE(?:$|:)|THIRD_PARTY_NOTICES\.md(?:$|:))/;
  const inline = [...source.matchAll(/`([^`\n]+)`/g)].map((match) => match[1].trim()).filter((value) => known.test(value));
  const code = [...source.matchAll(/(?:^|[\s"'(])((?:src|test|scripts|docs|dist|web|website|workers|bin|policy|\.github)\/[A-Za-z0-9_./-]+\.(?:js|mjs|md|json|css|html|toml|ya?ml))/gm)]
    .map((match) => match[1]);
  return [...inline, ...code];
}

async function filesUnder(relativeDirectory, predicate) {
  const base = path.join(root, relativeDirectory);
  const found = [];
  async function walk(directory) {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile() && predicate(entry.name)) found.push(path.relative(root, full).split(path.sep).join("/"));
    }
  }
  await walk(base);
  return found.sort();
}

async function exists(target) {
  try { await fs.access(target); return true; } catch { return false; }
}

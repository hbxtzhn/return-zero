import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const web = path.join(root, "web/dist");
const output = path.join(root, "publish");

if (!process.argv.includes("--skip-build")) {
  const build = spawnSync(process.execPath, ["build.mjs"], { cwd: root, stdio: "inherit" });
  if (build.error) throw build.error;
  if (build.status !== 0) process.exit(build.status ?? 1);
}

// Check the input before replacing an existing deployment bundle.
for (const file of ["index.html", "app.js", "styles.css", "favicon.svg"]) {
  if (!(await fs.stat(path.join(web, file)).catch(() => null))?.isFile()) {
    throw new Error(`Missing web/dist/${file}. Run npm run build:publish without --skip-build.`);
  }
}

await fs.rm(output, { recursive: true, force: true });
await fs.cp(web, output, { recursive: true });
// Only the self-hosted server expands the page-specific hints.
await fs.rm(path.join(output, "preloads.json"), { force: true });
const redirects = [
  "/github https://github.com/hbxtzhn/return-zero 302",
  "/install https://github.com/hbxtzhn/return-zero#readme 302",
  "/self-host https://github.com/hbxtzhn/return-zero/blob/main/docs/deploy.md 302",
  "/* /index.html 200",
];
// Only content-hashed chunks can be cached across deployments.
const mutable = ["index.html", "app.js", "styles.css", "katex.css", "dompurify.js", "mermaid.js",
  "frozen-client.js", "frozen-styles.css", "pdf.mjs", "pdf.worker.mjs", "cmaps/*", "standard_fonts/*", "favicon.svg"];
const headers = [
  ...mutable.map(file => `/${file}\n  Cache-Control: public, max-age=0, must-revalidate`),
  "/chunks/*\n  Cache-Control: public, max-age=31536000, immutable",
];
await Promise.all([
  fs.writeFile(path.join(output, "_redirects"), redirects.join("\n") + "\n"),
  fs.writeFile(path.join(output, "_headers"), headers.join("\n\n") + "\n"),
  ...["LICENSE", "THIRD_PARTY_NOTICES.md"].map(file => fs.copyFile(path.join(root, file), path.join(output, file))),
]);

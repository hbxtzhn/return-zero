/** @protects PDF viewer compatibility and safe loading of untrusted documents. */
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import * as pdfjs from "pdfjs-dist/build/pdf.mjs";
import ts from "typescript";

// Later 4.x releases removed the text-layer helpers used by the viewer.
const manifest = JSON.parse(await readFile(new URL("../../package.json", import.meta.url), "utf8"));
assert.equal(manifest.dependencies["pdfjs-dist"], pdfjs.version);
assert.equal(typeof pdfjs.renderTextLayer, "function");
assert.equal(typeof pdfjs.updateTextLayer, "function");

// Keep eval disabled on every load, including Node ingestion and cropping.
const src = path.resolve(import.meta.dirname, "../../src");
let loads = 0;
for (const file of await readdir(src, { recursive: true })) {
  if (!/\.m?js$/.test(file)) continue;
  const source = ts.createSourceFile(file, await readFile(path.join(src, file), "utf8"), ts.ScriptTarget.Latest);
  ts.forEachChild(source, function visit(node) {
    if (ts.isCallExpression(node) && /\bgetDocument$/.test(node.expression.getText(source))) {
      loads++;
      const options = node.arguments[0];
      const message = `${file}: getDocument must explicitly disable eval`;
      assert.ok(options && ts.isObjectLiteralExpression(options), message);
      const flag = [...options.properties].reverse().find(prop =>
        ts.isSpreadAssignment(prop) || prop.name?.getText(source) === "isEvalSupported");
      assert.ok(flag && ts.isPropertyAssignment(flag) && flag.initializer.kind === ts.SyntaxKind.FalseKeyword, message);
    }
    ts.forEachChild(node, visit);
  });
}
assert.ok(loads > 0, "expected PDF document loads in src");

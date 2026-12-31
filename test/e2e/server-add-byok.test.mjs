/** @protects Shared capture, administrator BYOK creation, follow-ups, deletion, attachment recovery, folder consent and re-locking. */
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";
import { TEST_ADMIN_KEY, startServerHost } from "../support/server-host.mjs";

const article = http.createServer((_request, response) => {
  response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  response.end(`<html><head><title>Capture fixture</title></head><body><article><h1>Capture fixture</h1>${"<p>This local article is long enough for the reader extractor to save it.</p>".repeat(5)}</article></body></html>`);
});
await new Promise(resolve => article.listen(0, "127.0.0.1", () => resolve(undefined)));
const port = /** @type {import("node:net").AddressInfo} */ (article.address()).port;
const host = await startServerHost({ env: { FETCH_ALLOW_PRIVATE_ADDRESSES: "1", LLM_BASE_URL: `http://127.0.0.1:${port}/v1` } });
const browser = await chromium.launch();
const context = await browser.newContext({ locale: "en-US" });
const llm = [], errors = [];
await context.route("**/*", route => {
  const url = new URL(route.request().url());
  if (url.pathname.startsWith("/api/") && route.request().postData()?.includes("fixture-personal-token")) errors.push("provider credential uploaded");
  if (url.pathname === "/fixture/v1/chat/completions") {
    assert.equal(route.request().headers().authorization, "Bearer fixture-personal-token");
    const folder = route.request().postData().includes("local project walkthrough");
    if (folder) {
      assert.doesNotMatch(route.request().postData(), /private-folder|DONT_SEND/);
      assert.match(route.request().postData(), /function main/);
    }
    const content = folder ? "# Folder guide\n\nEntry [[1:1]]." : llm.length ? "# Follow-up\n\nVisible branch answer." : "# Browser model\n\nVisible root answer.";
    llm.push("direct");
    return route.fulfill({ contentType: "text/event-stream", body: `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: [DONE]\n\n` });
  }
  if (url.pathname.startsWith("/api/llm") || url.pathname.includes("/chat/completions")) {
    llm.push(route.request().method());
    return route.abort();
  }
  return url.origin === host.baseUrl ? route.continue() : route.abort();
});
context.on("page", page => page.on("pageerror", error => errors.push(error.name)));
await context.addInitScript(() => {
  if (location.protocol !== "http:" || localStorage.getItem("rh-web-settings")) return;
  localStorage.setItem("rh-web-api-keys", JSON.stringify({ custom_endpoint: "fixture-personal-token" }));
  localStorage.setItem("rh-web-settings", JSON.stringify({ preset: "custom_endpoint", session_only: false, model: "fixture", base_url: `${location.origin}/fixture/v1`, model_source: "byok", output_language: "en" }));
});
try {
  const capture = await context.newPage();
  await capture.goto(`${host.baseUrl}/add`);
  await capture.fill("#capture-key", TEST_ADMIN_KEY);
  await capture.click("#capture-unlock");
  await capture.fill("#capture-url", `http://127.0.0.1:${port}/fixture`);
  await capture.click("#capture-save");
  await capture.locator("#capture-open").waitFor();
  const docs = await host.storage.listHoles();
  assert.equal(docs.length, 1);
  const url = `${host.baseUrl}/${docs[0].hole_id}`;
  assert.equal(await capture.getAttribute("#capture-open", "href"), `/${docs[0].hole_id}`);
  assert.ok(await capture.evaluate(() => !Object.keys(localStorage).some(key => key.startsWith("rh-byok-copy:"))));
  const bytes = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);
  await host.storage.putAsset(docs[0].hole_id, "paste-proof.png", bytes);
  const page = await context.newPage();
  await page.goto(url, { waitUntil: "networkidle" });
  await page.locator("body.rh-admin .card.root .doc-content").waitFor();
  await page.locator(".card.root .card-more").click();
  await page.click("#cm-delete");
  await page.waitForURL(`${host.baseUrl}/`);
  await page.locator("#blank-start").waitFor();
  assert.equal((await host.storage.listHoles()).length, 0);
  await page.click("#web-toast.visible [data-notice-action]");
  await page.locator(`.rail-row[data-hole="${docs[0].hole_id}"]`).waitFor({ state: "attached" });
  assert.deepEqual(new Uint8Array(await host.storage.getAsset(docs[0].hole_id, "paste-proof.png")), bytes);
  await page.goto(url);
  await page.locator("body.rh-admin .card.root .doc-content").waitFor();
  assert.deepEqual(llm, []);
  await page.click("#t-new");
  await page.fill("#composer-input", "# Shared draft\n\nImported from this browser.\n\nAnother paragraph.");
  await page.click("#composer-primary");
  await page.locator(".card.root", { hasText: "Imported from this browser" }).waitFor();
  assert.equal((await host.storage.listHoles()).length, 2);
  assert.deepEqual(llm, []);
  await page.click("#t-new");
  await page.fill("#composer-input", "Why keep a shared library?");
  const previousPath = new URL(page.url()).pathname;
  await page.click("#composer-primary");
  await page.waitForURL(next => next.pathname !== previousPath && next.pathname !== "/");
  await page.locator(".card.root", { hasText: "Visible root answer" }).waitFor();
  const id = new URL(page.url()).pathname.slice(1);
  await page.locator(`.rail-row[data-hole="${id}"]`, { hasText: "Browser model" }).waitFor({ state: "attached" });
  await page.locator(".card.root .nc-handle").evaluate(button => button.click());
  await page.fill(".card.root .nc-inner textarea", "Follow up");
  const savedBranch = page.waitForResponse(response => {
    const request = response.request();
    if (request.method() !== "PUT" || response.url() !== `${host.baseUrl}/api/holes/${id}`) return false;
    return request.postDataJSON().nodes.some(node => node.status === "answered" && node.markdown.includes("Visible branch answer"));
  });
  await page.locator('.card.root .nc-inner .lens[data-lens="explain"]').evaluate(button => button.click());
  assert.equal((await savedBranch).status(), 200);
  const saved = await host.storage.loadHole(id);
  assert.ok(saved.nodes.some(node => node.status === "answered" && node.markdown.includes("Visible branch answer")));
  assert.ok(await page.evaluate(() => !Object.keys(localStorage).some(key => key.startsWith("rh-byok-copy:"))));
  await page.reload();
  await page.locator(".card:not(.root)", { hasText: "Visible branch answer" }).waitFor();
  await page.locator(".card:not(.root) .card-more").click();
  assert.equal(await page.innerText("#cm-delete"), "Delete branch");
  await page.keyboard.press("Escape");
  await page.locator(".card.root .card-more").click();
  assert.equal(await page.innerText("#cm-delete"), "Delete document");
  await page.click("#cm-delete");
  await page.locator("#web-toast.visible [data-notice-action]").waitFor();
  assert.equal(await host.storage.loadHole(id), null);
  await page.click("#web-toast [data-notice-action]");
  await page.locator(`.rail-row[data-hole="${id}"]`).waitFor({ state: "attached" });
  assert.equal((await host.storage.loadHole(id)).nodes.length, 2);
  const directory = path.join(host.dataDir, "private-folder");
  await fs.mkdir(directory);
  await fs.writeFile(path.join(directory, "main.js"), "function main() { return 42; }");
  await fs.writeFile(path.join(directory, ".env"), "DONT_SEND");
  await page.click("#t-new");
  await page.fill("#composer-input", String.raw`E:\work\private-folder`);
  assert.equal(await page.getAttribute("#composer-card", "data-path"), "folder");
  // Folder selection is followed by a single source review.
  await page.evaluate(() => Object.defineProperty(window, "showDirectoryPicker", { value: undefined }));
  for (const accept of [false, true]) {
    const chooser = page.waitForEvent("filechooser");
    await page.click("#composer-primary");
    await (await chooser).setFiles(directory);
    const preview = page.locator(".project-preview");
    await preview.waitFor();
    const content = await preview.innerText();
    assert.match(content, /main.js/);
    assert.match(content, /visible to visitors/);
    assert.doesNotMatch(content, /\.env|private-folder/);
    await preview.locator(`[data-choice="${accept ? "send" : "cancel"}"]`).click();
    if (!accept) {
      await page.locator("#composer-primary:enabled").waitFor();
      assert.equal(llm.length, 2);
    }
  }
  await page.locator(".card.root", { hasText: "function main" }).waitFor();
  const folderDoc = await host.storage.loadHole(new URL(page.url()).pathname.slice(1));
  assert.match(folderDoc.nodes[0].markdown, /main.js:1/);
  assert.doesNotMatch(JSON.stringify(folderDoc), /private-folder|DONT_SEND|github.com/);
  const peer = await context.newPage();
  await peer.goto(url);
  await peer.locator("body.rh-admin .card.root").waitFor();
  await peer.click("#t-lock");
  await page.locator("body.rh-visitor").waitFor();
  await page.locator(".card.root .card-more").click();
  assert.equal(await page.locator("#cm-delete").isVisible(), false);
  await capture.locator("#capture-key").waitFor();
  await capture.fill("#capture-key", TEST_ADMIN_KEY);
  await capture.click("#capture-unlock");
  await capture.locator("#capture-url").waitFor();
  assert.ok(await page.locator("body.rh-visitor").count(), "another tab's unlock never grants this tab editing");
  assert.deepEqual(llm, ["direct", "direct", "direct"]);
  assert.deepEqual(errors, []);
  console.log("BYOK /add capture verification passed");
} finally {
  await browser.close();
  await host.close();
  await new Promise(resolve => article.close(resolve));
}

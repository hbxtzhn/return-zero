/** @protects Original server PDFs open, cache, recover and export offline for real browser readers. */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { extractSnapshotPayload } from "../../src/core/portable-import.js";
import { readAttentionPdfTwoPage } from "../support/attention-pdf.mjs";
import { startServerHost, TEST_ADMIN_KEY } from "../support/server-host.mjs";

const host = await startServerHost();
const browser = await chromium.launch();
const bytes = await readAttentionPdfTwoPage();
const read = host.storage.readVersionedAsset;
let downloads = 0;
let failNext = false;
let release = () => {};
let slow = Promise.resolve();
// Playwright routing disables caching. Hold or fail only the local server's source read.
host.storage.readVersionedAsset = async (id, name, unchanged) => {
  if (!name.endsWith(".pdf")) return read(id, name, unchanged);
  await slow;
  if (failNext) {
    failNext = false;
    return null;
  }
  const asset = await read(id, name, unchanged);
  if (asset?.bytes) downloads++;
  return asset;
};

/** @param {import("playwright").Page} page */
async function checkPages(page) {
  const first = page.locator('.card .rh-pdf-page[data-page="1"]');
  const title = first.locator(".rh-pdf-textlayer span", { hasText: "Attention Is All You Need" });
  await first.locator(".rh-pdf-canvas-generation canvas").waitFor();
  await title.scrollIntoViewIfNeeded();
  const word = await title.evaluate((span) => {
    const range = document.createRange();
    range.setStart(span.firstChild, 0);
    range.setEnd(span.firstChild, "Attention".length);
    const rect = range.getBoundingClientRect();
    return { left: rect.left, right: rect.right, y: rect.top + rect.height / 2 };
  });
  await page.mouse.move(word.left + 0.5, word.y);
  await page.mouse.down();
  await page.mouse.move(word.right - 0.25, word.y, { steps: 12 });
  assert.equal(await page.evaluate(() => window.getSelection().toString()), "Attention");
  await page.mouse.up();
  await page.keyboard.press("Escape");
  const second = page.locator('.card .rh-pdf-page[data-page="2"]');
  await second.scrollIntoViewIfNeeded();
  await second.locator(".rh-pdf-canvas-generation canvas").waitFor();
  await second.locator(".rh-pdf-textlayer span").first().waitFor();
}

try {
  const owner = await browser.newPage();
  owner.setDefaultTimeout(15000);
  await owner.goto(host.baseUrl);
  await owner.click("#t-lock");
  await owner.fill("#unlock-key", TEST_ADMIN_KEY);
  await owner.click("#unlock-submit");
  await owner.locator("body.rh-admin").waitFor();
  await owner.setInputFiles("#file-md", { name: "attention.pdf", mimeType: "application/pdf", buffer: bytes });
  await owner.locator('.card .rh-pdf-page[data-page="2"]').waitFor();
  const url = owner.url();
  const title = await owner.locator(".card-title").innerText();
  assert.ok(title.trim());
  // Discard the parsed document primed by import. Both roles now start from a real URL.
  for (const role of ["owner", "visitor"]) {
    const page = role === "owner" ? owner : await browser.newPage();
    page.setDefaultTimeout(15000);
    await page.goto("about:blank");
    downloads = 0;
    slow = new Promise((resolve) => { release = () => resolve(); });
    const request = page.waitForRequest((req) => /\/assets\/[^/]+\.pdf\?v=.+/.test(req.url()));
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await request;
    assert.equal(await page.locator("body.rh-admin").count(), page === owner ? 1 : 0);
    assert.equal(await page.locator(".card-title").innerText(), title);
    assert.equal(await page.locator(".rh-pdf-canvas-generation canvas").count(), 0);
    await page.click("#t-share");
    await page.locator("#sharemenu.visible").waitFor();
    await page.keyboard.press("Escape");
    release();
    await checkPages(page);
    assert.equal(downloads, 1);
    await page.goto("about:blank");
    await page.goto(url);
    await checkPages(page);
    assert.equal(downloads, 1, "second open must use the cached PDF");
    await page.close();
  }

  const retry = await browser.newPage();
  retry.setDefaultTimeout(15000);
  failNext = true;
  const failed = retry.waitForResponse((res) => res.url().includes(".pdf?v=") && res.status() === 404);
  await retry.goto(url);
  await failed;
  const error = retry.locator(".rh-pdf-toolbar.error .rh-pdf-toolbar-message");
  await error.waitFor();
  assert.ok((await error.innerText()).trim());
  assert.equal(await retry.locator(".card-title").innerText(), title);
  await retry.reload();
  await checkPages(retry);
  assert.equal(await error.count(), 0);

  await retry.click("#t-share");
  const download = retry.waitForEvent("download");
  await retry.click("#sm-export");
  const snapshot = path.join(host.dataDir, "offline.html");
  await (await download).saveAs(snapshot);
  await retry.close();
  const html = await fs.readFile(snapshot, "utf8");
  const projection = JSON.parse(extractSnapshotPayload(html));
  const name = projection.hole.nodes[0].extensions.pdf.source.asset;
  assert.equal(projection.assets[name], bytes.toString("base64"));
  const offline = await browser.newPage({ offline: true });
  offline.setDefaultTimeout(15000);
  await offline.goto(pathToFileURL(snapshot).href);
  await checkPages(offline);
  await offline.close();
  console.log("server original PDF: owner and visitor, one download per context, recovery and offline snapshot");
} finally {
  release();
  await browser.close();
  await host.close();
}

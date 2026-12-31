/** @protects Opening a stored SVG displays the image without running scripts or exposing app storage. */
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { buildHole } from "../support/knowledge-fixtures.mjs";
import { startServerHost } from "../support/server-host.mjs";

const host = await startServerHost();
const browser = await chromium.launch();
try {
  const hole = buildHole({ title: "Figure", markdown: "![figure](asset:figure.svg)" });
  await host.storage.saveHole(hole);
  await host.storage.putAsset(hole.hole_id, "figure.svg", Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20">
    <style>rect { fill: green }</style>
    <rect width="20" height="20"/>
    <script>document.documentElement.setAttribute("data-ran", "yes")</script>
  </svg>`));
  const url = `${host.baseUrl}/api/holes/${hole.hole_id}/assets/figure.svg`;
  const context = await browser.newContext();
  const app = await context.newPage();
  await app.goto(host.baseUrl);
  await app.evaluate(() => localStorage.setItem("svg-test", "fixture"));
  await app.goto(`${host.baseUrl}/${hole.hole_id}`);
  const image = app.locator('img[alt="figure"]').first();
  await image.waitFor();
  assert.ok(await image.evaluate(async el => { await el.decode(); return el.naturalWidth; }) > 0, "the document still shows the image");
  const page = await context.newPage();
  await page.goto(await image.evaluate(el => el.src));
  await assert.rejects(page.evaluate(() => localStorage.getItem("svg-test")), /SecurityError/, "the shown image opened on its own is not part of this site");
  await page.goto(url);
  assert.equal(await page.locator("rect").evaluate(el => getComputedStyle(el).fill), "rgb(0, 128, 0)");
  assert.equal(await page.locator("svg").getAttribute("data-ran"), null, "direct SVG scripts must not run");
  await assert.rejects(page.evaluate(() => localStorage.getItem("svg-test")), /SecurityError/);
} finally {
  await browser.close();
  await host.close();
}

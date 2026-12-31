/** @protects Server images never block text, move a reading place, or require repeat downloads. */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { chromium } from "playwright";
import { extractSnapshotPayload } from "../../src/core/portable-import.js";
import { buildHole } from "../support/knowledge-fixtures.mjs";
import { startServerHost } from "../support/server-host.mjs";

const host = await startServerHost();
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
const page = await context.newPage();
page.setDefaultTimeout(10000);
const pending = new Map();
const downloads = [];
// Delay real responses, not Playwright routes: routing turns off the HTTP cache.
const read = host.storage.readVersionedAsset;
host.storage.readVersionedAsset = async (id, name, unchanged) => {
  await pending.get(name)?.promise;
  if (name === "gone.png") return null;
  const result = await read(id, name, unchanged);
  if (result?.bytes) downloads.push(result.bytes.length);
  return result;
};
function delay(name) {
  let release = () => {};
  const promise = new Promise((resolve) => { release = () => resolve(undefined); });
  pending.set(name, { promise, release });
  return release;
}
async function seed(markdown, scroll = 0) {
  const hole = buildHole({ title: "Light and water", markdown });
  const id = hole.root_id;
  hole.nodes[0].extensions.generated_images = { "gen-abcdefgh.png": { prompt: "A quiet lake" } };
  hole.view_state = { mode: "reader", node_id: id, reader: { trail: [id] }, scrolls: { [id]: scroll } };
  await host.storage.saveHole(hole);
  return hole.hole_id;
}
const pane = page.locator(".reader-pane .doc-content").first();
const images = pane.locator("img");
const layout = () => images.evaluateAll((items) => items.map((img) => {
  const { x, y, width, height } = img.getBoundingClientRect();
  return [x, y, width, height];
}));
const frames = () => page.evaluate(() => new Promise((done) =>
  requestAnimationFrame(() => requestAnimationFrame(() => done(null)))));
try {
  const assets = new Map();
  /** @type {Array<[string, number, number]>} */
  const examples = [["gen-abcdefgh.png", 960, 480], ["small.png", 90, 48], ["portrait.png", 170, 320]];
  for (const [name, width, height] of examples) {
    const base64 = await page.evaluate(([w, h]) => {
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const c = canvas.getContext("2d");
      c.fillStyle = "#b4dee2";
      c.fillRect(0, 0, w, h);
      c.fillStyle = "#f9db95";
      c.beginPath();
      c.arc(w * 0.7, h * 0.38, Math.min(w, h) / 6, 0, 2 * Math.PI);
      c.fill();
      c.fillStyle = "#297586";
      c.fillRect(0, h * 0.6, w, h);
      return canvas.toDataURL().split(",")[1];
    }, [width, height]);
    assets.set(name, Buffer.from(base64, "base64"));
  }
  const id = await seed("## Reflections\n\nA still lake mirrors the morning sky.\n\n![Lake](asset:gen-abcdefgh.png)\n\nThe horizon separates the water from the sky.\n\n![Small](asset:small.png)\n\n![Portrait](asset:portrait.png)");
  for (const [name, bytes] of assets) await host.storage.putAsset(id, name, bytes);
  const release = [...assets.keys()].map(delay);
  const url = host.baseUrl + "/" + id;
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await pane.getByText("A still lake mirrors the morning sky.").waitFor();
  await page.evaluate(() => document.fonts.ready);
  await frames();
  assert.equal(await images.count(), 3);
  assert.ok(await images.evaluateAll((items) => items.every((img) => !img.complete && img.loading !== "lazy")));
  const reserved = await layout();
  await page.screenshot({ path: "test-artifacts/server-images/pending.png" });
  release[0]();
  await images.first().evaluate((img) => img.decode());
  assert.equal(await images.last().evaluate((img) => img.complete), false);
  release[1]();
  release[2]();
  await images.evaluateAll((items) => Promise.all(items.map((img) => img.decode())));
  await frames();
  const arrived = await page.screenshot({ path: "test-artifacts/server-images/arrived.png" });
  const loaded = await layout();
  assert.deepEqual(reserved, loaded, "each image reserves exactly its final space");
  await images.evaluateAll((items) => items.forEach((img) => {
    img.removeAttribute("width");
    img.removeAttribute("height");
  }));
  assert.deepEqual(await layout(), loaded, "matches the original unconstrained natural size, capped by the pane");
  assert.ok(arrived.equals(await page.screenshot()), "the final phone screenshot is pixel-identical without dimension hints");
  console.log("layout (x,y,width,height)", loaded);
  await images.first().click();
  await page.locator(".rh-lightbox-img").waitFor();
  assert.equal(await page.locator(".rh-lightbox-caption").count(), 0);
  await page.keyboard.press("Escape");
  assert.equal(downloads.length, 3);
  console.log("first open", downloads.length, "downloads", downloads.reduce((a, b) => a + b, 0), "bytes");
  downloads.length = 0;
  await page.goto("about:blank");
  await page.goto(url);
  await images.first().waitFor();
  await images.evaluateAll((items) => Promise.all(items.map((img) => img.decode())));
  assert.equal(await images.count(), 3);
  console.log("second open", downloads.length, "downloads", downloads.reduce((a, b) => a + b, 0), "bytes");
  assert.deepEqual(downloads, []);

  for (const action of ["#sm-export", "#sm-portable"]) {
    await page.click("#t-share");
    const download = page.waitForEvent("download");
    await page.click(action);
    const text = await fs.readFile(await (await download).path(), "utf8");
    const projection = JSON.parse(action === "#sm-export" ? extractSnapshotPayload(text) : text);
    for (const [name, bytes] of assets) assert.equal(projection.assets[name], bytes.toString("base64"));
    if (action === "#sm-export") {
      const offline = await browser.newPage({ offline: true });
      await offline.setContent(text);
      const embedded = offline.locator('.doc-content img[alt="Lake"]').first();
      await embedded.evaluate((img) => img.decode());
      assert.match(await embedded.getAttribute("src"), /^data:image\/png;/);
      await offline.close();
    }
  }

  const missing = await seed("Still readable.\n\n![Lost](asset:gone.png)\n\n![Found](asset:small.png)");
  for (const name of ["gone.png", "small.png"]) await host.storage.putAsset(missing, name, assets.get("small.png"));
  const failed = page.waitForResponse((res) => res.url().includes("/gone.png") && res.status() === 404);
  await page.goto(host.baseUrl + "/" + missing);
  await failed;
  await pane.getByText("Still readable.").waitFor();
  await pane.locator('img[alt="Found"]').evaluate((img) => img.decode());
  assert.equal(await pane.locator('img[alt="Lost"]').evaluate((img) => img.naturalWidth), 0);

  for (const intent of ["restore", "wheel", "touchstart"]) {
    const late = await seed("![River](asset:river.svg)\n\n" + Array.from({ length: 60 }, (_, i) => "River bank " + i).join("\n\n"), 440);
    await host.storage.putAsset(late, "river.svg", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="260" height="200"><rect width="260" height="200" fill="blue"/></svg>'));
    const show = delay("river.svg");
    await page.goto(host.baseUrl + "/" + late, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => document.querySelector(".pane-scroll")?.scrollTop === 440);
    await page.evaluate(() => document.fonts.ready);
    await frames();
    const line = pane.getByText("River bank 13", { exact: true });
    const before = (await line.boundingBox()).y;
    assert.ok(before > 0 && before < 844);
    if (intent !== "restore") {
      // Isolate the application's correction from native browser scroll anchoring.
      await page.locator(".pane-scroll").first().evaluate((el, type) => {
        el.dispatchEvent(new Event(type, { bubbles: true }));
        el.style.overflowAnchor = "none";
        el.scrollTop = 800;
      }, intent);
      await frames();
      await frames();
      await page.locator(".pane-scroll").first().evaluate((el) => { el.style.overflowAnchor = "none"; });
    }
    show();
    await images.first().evaluate((img) => img.decode());
    await frames();
    if (intent === "restore") {
      assert.ok(Math.abs((await line.boundingBox()).y - before) <= 1, "text stays put as an unsized image above it arrives");
    } else {
      assert.equal(await page.locator(".pane-scroll").first().evaluate((el) => el.scrollTop), 800, intent + " ends correction");
    }
  }
} finally {
  for (const gate of pending.values()) gate.release();
  await browser.close();
  await host.close();
}

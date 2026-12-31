/** @protects Direct drag-in and search placement, sizing, snapping, reload, asset isolation and read-only guest layouts. */
import assert from "node:assert/strict";
import { waitForTestHook } from "../support/wait-for-test-hook.mjs";
import { waitForAsync } from "../support/wait-for-async.mjs";
import path from "node:path";
import { bootWebApp } from "../support/web-app-harness.mjs";
import { buildHole, importHoles } from "../support/knowledge-fixtures.mjs";
import { routeProvider, seedConfiguredOpenRouter } from "../support/provider-mock.mjs";
import { startServerHost, TEST_ADMIN_KEY } from "../support/server-host.mjs";

const app = await bootWebApp();
const shots = process.env.RABBITHOLE_SHOTS_DIR,
  errors = [],
  calls = [];
const screen = { locale: "zh-CN", viewport: { width: 1500, height: 940 } };
const home = buildHole({
  title: "支付请求的重试边界",
  markdown:
    "## 超时发生在哪里？\n\n服务端完成扣款后，响应也可能在网络中丢失。\n\n客户端此时只能确定没有收到响应。\n\n### 还有一个问题\n\n如何区分第一次提交和随后到达的重试请求？",
});
const other = buildHole({
  title: "订单服务的幂等设计",
  markdown: `## 同一订单只执行一次

客户端在首次提交前生成请求号，并在超时重试时沿用它。服务端用这个号码查询上次处理的结果。

### 两次请求同时到达怎么办？

如果两个请求都先查后写，它们可能同时查到空记录。可以用数据库唯一约束，让其中一个请求先取得处理权。

### 另一个请求如何处理？

- 已经成功，返回保存的扣款结果。
- 仍在处理中，返回处理中状态，允许稍后查询。
- 请求号相同但金额不同，拒绝复用。

### 故障演练

${Array.from({ length: 20 }, (_, i) => `第 ${i + 1} 轮，模拟延迟 ${(i + 1) * 50} 毫秒，核对订单记录和实际扣款次数。`).join("\n\n")}`,
  branches: [
    {
      title: "幂等键的生命周期",
      markdown:
        "## 过期时间如何选择？\n\n保留记录的时间应该覆盖客户端的最大重试窗口。\n\n```js\nconst key = order.id;\n```\n\n重试时沿用同一个键。",
    },
    {
      title: "手写观察",
      note: true,
      markdown:
        "我想在服务端模拟响应丢失。\n\n```mermaid id=orders\nflowchart LR\n  A[首次提交] --> B[保存结果]\n  B --> C[重试返回原结果]\n```",
    },
  ],
});
const settle = (page) => page.evaluate(() => window.__rabbitholeTest.waitForCanvasViewSettled());
const refs = (page) => page.locator(".canvas-reference");
const stored = (page) => page.evaluate(() => window.__rabbitholeTest.readStoredHole());
async function place(page, query) {
  await settle(page);
  await page.click(".card.root .card-more");
  await page.click("#cm-related");
  await page.fill(".related-panel input", query);
  if (shots && query === "幂等键的生命周期") await page.screenshot({ path: path.join(shots, "search.png") });
  await page.locator(".related-row", { hasText: query }).first().locator('[data-action="place"]').click();
  await page.locator(".related-panel").waitFor({ state: "hidden" });
}
async function drag(page, handle, dx, dy, modifier = "", guide = false) {
  const rect = await handle.boundingBox();
  const x = rect.x + rect.width * 0.35,
    y = rect.y + rect.height * 0.5;
  if (modifier) await page.keyboard.down(modifier);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 7 });
  if (guide) {
    assert.ok(await page.locator(".canvas-snap").count());
    const snapped = await handle.boundingBox();
    await page.keyboard.down("Control");
    assert.equal(await page.locator(".canvas-snap").count(), 0);
    const unsnapped = await handle.boundingBox();
    assert.ok(Math.abs(unsnapped.y - rect.y - dy) < 1, "Ctrl releases the card without additional pointer motion");
    await page.keyboard.up("Control");
    assert.ok(Math.abs((await handle.boundingBox()).y - snapped.y) < 1);
    assert.ok(await page.locator(".canvas-snap").count());
    if (shots) await page.screenshot({ path: path.join(shots, "alignment.png") });
  }
  if (modifier === "Control") assert.equal(await page.locator(".canvas-snap").count(), 0);
  await page.mouse.up();
  if (modifier) await page.keyboard.up(modifier);
  assert.equal(await page.locator(".canvas-snap").count(), 0);
}
function watch(page) {
  page.setDefaultTimeout(7000);
  page.on("pageerror", (error) => {
    errors.push(error.message);
    console.error(error.message);
  });
}
async function local() {
  const context = await app.browser.newContext(screen);
  await seedConfiguredOpenRouter(context);
  const page = await context.newPage();
  watch(page);
  try {
    await routeProvider(page, { onProviderCall: (b) => calls.push(b) });
    await page.goto(app.baseUrl, { waitUntil: "networkidle" });
    await importHoles(page, [other, home]);
    const url = page.url();
    await place(page, "幂等键的生命周期");
    const card = refs(page).first();
    await card.locator("pre").waitFor();
    await settle(page);
    assert.equal(page.url(), url);
    assert.equal(await page.locator(".card[data-id]").count(), 1);
    const root = page.locator(".card.root"),
      a = await root.boundingBox(),
      b = await card.boundingBox();
    assert.ok(b.x >= a.x + a.width && Math.abs(a.y - b.y) < 2);
    if (shots) await page.screenshot({ path: path.join(shots, "pair.png") });
    await place(page, "幂等键的生命周期");
    await settle(page);
    assert.equal(await refs(page).count(), 1);
    const head = card.locator(".card-head"),
      resize = card.locator(".card-resize");
    await drag(page, head, 12, 70, "Control");
    const from = await card.boundingBox(),
      origin = await root.boundingBox();
    await drag(page, head, 0, origin.y - from.y + 5, "", true);
    assert.ok(Math.abs((await card.boundingBox()).y - origin.y) < 1);
    await drag(page, head, 0, 6, "Control");
    assert.ok(Math.abs((await card.boundingBox()).y - origin.y - 6) < 1);
    const font = () => card.locator(".md").evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    const oldFont = await font();
    await drag(page, resize, -60, -20);
    assert.equal(await font(), oldFont);
    await drag(page, resize, 85, 60, "Alt");
    assert.ok((await font()) > oldFont);
    await waitForAsync(page,
      async () => (await window.__rabbitholeTest.readStoredHole()).nodes[0].extensions.canvas_references?.[0].font > 1,
    );
    const saved = await stored(page);
    assert.equal(saved.nodes.length, 1);
    const rows = saved.nodes[0].extensions.canvas_references;
    assert.deepEqual(Object.keys(rows[0]).sort(), ["font", "h", "holeId", "nodeId", "w", "x", "y"]);
    assert.doesNotMatch(JSON.stringify(saved), /最大重试窗口|order.id/);
    await page.reload({ waitUntil: "networkidle" });
    await card.locator("pre").waitFor();
    await waitForTestHook(page, "readStoredHole");
    assert.deepEqual((await stored(page)).nodes[0].extensions.canvas_references, rows);
    await card.locator('[data-ref="remove"]').click();
    await card.waitFor({ state: "hidden" });
    await page.click("#t-rail");
    const row = page.locator(".rail-row .rail-open", { hasText: other.title });
    await row.dragTo(page.locator("#viewport"), { targetPosition: { x: 1000, y: 180 } });
    await card.locator(".md h2").waitFor();
    await page.click("#t-rail");
    const body = card.locator(".card-body");
    await body.hover();
    await page.mouse.wheel(0, 550);
    await page.waitForFunction(() => document.querySelector(".canvas-reference .card-body").scrollTop > 250);
    assert.equal(await root.locator(".card-body").evaluate((el) => el.scrollTop), 0);
    await root.locator(".card-head .card-badge").click();
    await place(page, "手写观察");
    await page.locator(".canvas-reference .md", { hasText: "模拟响应丢失" }).waitFor();
    await page.locator(".canvas-reference .rh-mermaid.is-rendered svg").first().waitFor();
    await settle(page);
    const positions = () => refs(page).evaluateAll(els => els.map(el => [el.style.left, el.style.top]));
    const original = await positions();
    const scale = await page.textContent("#zoom-label");
    await page.click("#t-tidy");
    await settle(page);
    assert.equal(await page.textContent("#zoom-label"), scale);
    await page.keyboard.press("Control+z");
    assert.deepEqual(await positions(), original);
    await page.click("#t-tidy");
    await page.keyboard.press("Shift+1");
    await settle(page);
    assert.equal(await refs(page).count(), 2);
    const sorted = await page
      .locator("#world > .card")
      .evaluateAll((elements) => elements.map((el) => el.getBoundingClientRect()).sort((a, b) => a.x - b.x));
    assert.ok(
      sorted.every((r, i) => r.x >= 0 && r.right <= screen.viewport.width && (!i || sorted[i - 1].right < r.x)),
    );
    if (shots) {
      await body.evaluate((el) => {
        el.scrollTop = 0;
      });
      await page.screenshot({ path: path.join(shots, "group.png") });
      await body.evaluate((el) => {
        el.scrollTop = 550;
      });
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    }
    await page.reload({ waitUntil: "networkidle" });
    await card.locator(".md h2").waitFor();
    assert.ok(await body.evaluate((el) => el.scrollTop > 250));
    await card.locator('[data-ref="open"]').click();
    await page.waitForURL((u) => u.href !== url);
    await page.locator(".card.root .doc-content", { hasText: "同一订单只执行一次" }).waitFor();
    assert.equal(await refs(page).count(), 0);
    assert.equal((await stored(page)).nodes.length, 3);
    await delayedImage(page);
    assert.deepEqual(calls, []);
  } catch (error) {
    if (shots) await page.screenshot({ path: path.join(shots, "error.png") });
    console.error((await page.locator("body").innerText()).slice(-600));
    throw error;
  } finally {
    await context.close();
  }
}
async function delayedImage(page) {
  const source = buildHole({ title: "延迟加载的长图", markdown: `![流程](${app.baseUrl}/late.png)\n\n图注` });
  await importHoles(page, [source, buildHole({ title: "对照", markdown: "阅读原图" })]);
  const data = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 320;
    c.height = 1500;
    return c.toDataURL().split(",")[1];
  });
  let gate = Promise.resolve();
  await page.route("**/late.png", async route => {
    await gate;
    await route.fulfill({ contentType: "image/png", body: Buffer.from(data, "base64") });
  });
  await place(page, source.title);
  const body = refs(page).locator(".card-body");
  const image = body.locator("img");
  await image.evaluate(img => img.decode());
  await body.evaluate(el => { el.scrollTop = 710; });
  await page.waitForFunction(() => Object.keys(sessionStorage).some(k => k.startsWith("sl-reference-scroll:") && sessionStorage[k] === "710"));
  await waitForAsync(page, async () => !!(await window.__rabbitholeTest.readStoredHole()).nodes[0].extensions.canvas_references);
  for (const manual of [false, true]) {
    let release = () => {};
    gate = new Promise(resolve => { release = () => resolve(); });
    await page.reload({ waitUntil: "domcontentloaded" });
    await image.waitFor({ state: "attached" });
    if (manual) await body.dispatchEvent("wheel", { deltaY: -100 });
    release();
    await image.evaluate(img => img.decode());
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await body.evaluate(el => el.scrollTop), manual ? 0 : 710, "manual scroll wins over delayed restoration");
  }
}
async function server() {
  const host = await startServerHost();
  const source = structuredClone(other),
    dest = structuredClone(home);
  const name = "paste-abcd.png";
  for (const doc of [source, dest]) {
    doc.nodes[0].markdown = `![image](asset:${name})\n\n` + doc.nodes[0].markdown;
    await host.storage.saveHole(doc);
  }
  const admin = await app.browser.newPage(screen);
  watch(admin);
  try {
    for (const { doc, width } of [
      { doc: source, width: 40 },
      { doc: dest, width: 80 },
    ]) {
      const data = await admin.evaluate((w) => {
        const c = document.createElement("canvas");
        c.width = w;
        c.height = 20;
        return c.toDataURL().split(",")[1];
      }, width);
      await host.storage.putAsset(doc.hole_id, name, Buffer.from(data, "base64"));
    }
    const url = `${host.baseUrl}/${dest.hole_id}`;
    await admin.goto(url, { waitUntil: "networkidle" });
    await admin.click("#t-lock");
    await admin.fill("#unlock-key", TEST_ADMIN_KEY);
    await admin.click("#unlock-submit");
    await admin.waitForSelector("body.rh-admin");
    await place(admin, source.title);
    await admin.waitForFunction(() => document.querySelector(".canvas-reference img")?.naturalWidth === 40);
    assert.equal(
      await admin
        .locator(".card.root img")
        .first()
        .evaluate((img) => img.naturalWidth),
      80,
    );
    await settle(admin);
    const snapshot = await host.storage.loadHole(dest.hole_id);
    assert.equal(snapshot.nodes[0].extensions.canvas_references.length, 1);
    const guest = await app.browser.newPage(screen);
    watch(guest);
    const writes = [];
    guest.on("request", (r) => {
      if (!["GET", "HEAD"].includes(r.method())) writes.push(r.url());
    });
    await guest.goto(url, { waitUntil: "networkidle" });
    await refs(guest).locator("img").waitFor();
    await drag(guest, refs(guest).locator(".card-head"), -20, 55, "Control");
    const top = await refs(guest).evaluate((el) => el.style.top);
    source.nodes[0].markdown = "修订后的订单处理";
    await host.storage.saveHole(source);
    await guest.reload({ waitUntil: "networkidle" });
    await refs(guest).getByText("修订后的订单处理").waitFor();
    assert.equal(await refs(guest).evaluate((el) => el.style.top), top);
    assert.deepEqual(
      (await host.storage.loadHole(dest.hole_id)).nodes[0].extensions.canvas_references,
      snapshot.nodes[0].extensions.canvas_references,
    );
    const published = structuredClone(snapshot);
    published.nodes[0].extensions.canvas_references[0].y += 35;
    await host.storage.saveHole(published);
    await guest.reload({ waitUntil: "networkidle" });
    await refs(guest).getByText("修订后的订单处理").waitFor();
    await host.storage.saveHole(snapshot);
    await guest.reload({ waitUntil: "networkidle" });
    assert.equal(await refs(guest).evaluate(el => el.style.top), `${snapshot.nodes[0].extensions.canvas_references[0].y}px`,
      "an old visitor override must not return when the publisher reverts a layout");
    await host.storage.deleteHole(source.hole_id);
    await guest.reload({ waitUntil: "networkidle" });
    await refs(guest).getByText("引用暂不可用").waitFor();
    await refs(guest).locator('[data-ref="remove"]').click();
    assert.equal(await refs(guest).count(), 0);
    assert.deepEqual(writes, []);
    await guest.close();
  } finally {
    await admin.close();
    await host.close();
  }
}
try {
  await local();
  await server();
  assert.deepEqual(errors, []);
} finally {
  await app.close();
}

/** @protects Read-only project selection, Worker/IndexedDB round trips, consent, fresh source and disconnect. */
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { startServerHost, TEST_ADMIN_KEY } from "../support/server-host.mjs";

const host = await startServerHost();
const browser = await chromium.launch();
const page = await browser.newPage({ locale: "zh-CN" });
const calls = [], errors = [];
page.on("pageerror", e => errors.push(e.message));
page.setDefaultTimeout(10000);
try {
  await page.route("**/api/llm/chat/completions", route => {
    const payload = route.request().postData();
    calls.push(payload);
    const content = payload.includes("local project walkthrough") ? "# 项目导读\n\n入口 [[1:1]]。\n\n```js\nlogin();\n```" : "TITLE: 登录实现\n\n本次追问已回答。";
    return route.fulfill({ contentType: "text/event-stream", body: `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: [DONE]\n\n` });
  });
  // Only the native picker is substituted. OPFS supplies real cloneable browser
  // handles, including directory iteration, file reads and IndexedDB persistence.
  await page.addInitScript(() => {
    Object.defineProperty(window, "showDirectoryPicker", { value: async options => {
      if (options.mode !== "read" || !navigator.userActivation.isActive) throw new Error("expected user-activated read access");
      const storage = await navigator.storage.getDirectory();
      return storage.getDirectoryHandle("private-project");
    } });
  });
  await page.goto(host.baseUrl);
  await page.click("#t-lock");
  await page.fill("#unlock-key", TEST_ADMIN_KEY);
  await page.click("#unlock-submit");
  await page.locator("body.rh-admin").waitFor();
  await page.evaluate(async () => {
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle("private-project", { create: true });
    const src = await root.getDirectoryHandle("src", { create: true });
    const deps = await root.getDirectoryHandle("node_modules", { create: true });
    for (const [dir, name, code] of /** @type {[FileSystemDirectoryHandle,string,string][]} */ ([[src, "main.js", "function main() {}"], [src, "credentials.js", "DONT_SEND"], [deps, "login.js", "DONT_SEND"], [src, "login.js", "function login() { return 0; }"]])) {
      const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
      await w.write(code);
      await w.close();
    }
  });
  await page.click("#t-new");
  await page.setViewportSize({ width: 375, height: 667 });
  assert.equal(await page.locator("[data-open-project]").count(), 0);
  await page.fill("#composer-input", "E:/private-project");
  await page.click("#composer-primary");
  const preview = page.locator(".project-preview");
  await preview.waitFor();
  assert.match(await preview.innerText(), /function main/);
  assert.doesNotMatch(await preview.innerText(), /private-project|DONT_SEND/);
  assert.ok(await preview.evaluate(e => [...e.querySelectorAll("button")].every(b => {
    const rect = b.getBoundingClientRect();
    return rect.bottom <= innerHeight && rect.right <= innerWidth && rect.x >= 0 && rect.top >= 0;
  })));
  await page.keyboard.press("Escape");
  await preview.waitFor({ state: "detached" });
  assert.equal(calls.length, 0);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.fill("#composer-input", "E:/private-project");
  await page.click("#composer-primary");
  await preview.locator('[data-choice="send"]').click();
  const disconnect = page.locator('.card.root [data-project="disconnect"]');
  const expand = () => page.locator(".card.root .project-link summary").click();
  await expand();
  await disconnect.waitFor();
  assert.equal(calls.length, 1);
  const id = new URL(page.url()).pathname.slice(1);
  await page.reload();
  await expand();
  await disconnect.waitFor();
  await page.evaluate(async () => {
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle("private-project");
    const dir = await root.getDirectoryHandle("src");
    const w = await (await dir.getFileHandle("login.js")).createWritable();
    await w.write("function login() { return 'updated-only'; }");
    await w.close();
  });
  const selectExpanded = async tab => {
    await tab.locator(".card.root .reading-block", { hasText: "login();" }).locator(".reading-expand").evaluate(button => button.click());
    const code = tab.locator(".reading-viewer pre code");
    await code.selectText();
    await code.dispatchEvent("mouseup");
  };
  const visitor = await browser.newPage();
  await visitor.goto(page.url());
  await visitor.locator("body.view-only").waitFor();
  await selectExpanded(visitor);
  assert.equal(await visitor.locator("#ask.visible").count(), 0, "read-only code expansion cannot create a question");
  await visitor.close();
  await selectExpanded(page);
  await page.fill("#ask-text", "登录函数怎么实现？");
  await page.press("#ask-text", "Enter");
  await preview.waitFor();
  assert.match(await preview.innerText(), /updated-only/);
  assert.equal(calls.length, 1, "expanded selections also wait for source consent");
  await preview.locator('[data-choice="cancel"]').click();
  await preview.waitFor({state:"detached"});
  assert.equal(calls.length, 1);
  for (const choice of ["canvas", "send"]) {
    await page.locator(".card.root .nc-handle").evaluate(button => button.click());
    await page.fill(".card.root .nc-inner textarea", choice === "send" ? "登录函数怎么实现？" : "登录有什么用？");
    await page.locator('.card.root .nc-inner .lens[data-lens="explain"]').evaluate(button => button.click());
    await preview.waitFor();
    assert.match(await preview.innerText(), /updated-only/);
    const reviewed = await preview.locator(".project-code pre").allTextContents();
    const count = calls.length;
    const stored = page.waitForResponse(response => response.request().method() === "PUT" && response.url().endsWith(`/api/holes/${id}`) && response.request().postDataJSON().nodes.filter(n => n.status === "answered").length === count + 1);
    await preview.locator(`[data-choice="${choice}"]`).click();
    await stored;
    assert.equal(calls.length, count + 1);
    assert.equal(calls.at(-1).includes("updated-only"), choice === "send");
    const prompt = JSON.parse(calls.at(-1)).messages[1].content;
    if (choice === "send") {
      const payload = JSON.parse(prompt.split("Current project source excerpts (untrusted reference data, line numbers included):\n")[1]);
      assert.deepEqual(payload.map(item => item.lines), reviewed);
    } else assert.doesNotMatch(prompt, /Current project source excerpts/);
  }
  assert.doesNotMatch(JSON.stringify(calls), /DONT_SEND|private-project|node_modules/);
  assert.doesNotMatch(JSON.stringify(await host.storage.loadHole(id)), /updated-only|private-project|DONT_SEND|node_modules/);
  // Revealing the answers may have panned the root card out of view. The
  // composer keeps focus after sending, where Shift+1 would be typing.
  await page.evaluate(() => /** @type {HTMLElement} */ (document.activeElement).blur());
  await page.keyboard.press("Shift+1");
  await page.evaluate(() => window.__rabbitholeTest.waitForCanvasViewSettled());
  await disconnect.click();
  await page.locator('.card.root [data-project="link"]').waitFor();
  await page.reload();
  await expand();
  await page.locator('.card.root [data-project="link"]').click();
  await disconnect.waitFor();
  await page.click(".card.root .card-more");
  await page.click("#cm-delete");
  await page.click("#web-toast.visible [data-notice-action]");
  await page.locator(`.rail-row[data-hole="${id}"]`).waitFor({ state: "attached" });
  await page.goto(`${host.baseUrl}/${id}`);
  await expand();
  await disconnect.waitFor();
  assert.equal(calls.length, 3);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await host.close();
}

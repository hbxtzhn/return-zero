/** @protects Stable server and BYOK inputs, admin authorization changes, delayed requests and model actions. */
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { serveStatic } from "../support/static-server.mjs";

const server = await serveStatic(process.cwd());
const address = /** @type {import("node:net").AddressInfo} */ (server.address());
const url = `http://127.0.0.1:${address.port}/test/fixtures/server-settings-form.html`;
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 900, height: 1000 } });
page.setDefaultTimeout(5000);
let errors = 0;
page.on("pageerror", () => errors++);
page.on("console", msg => { if (msg.type() === "log" || msg.type() === "warning") errors++; });
const field = name => page.locator(`#admin-llm-${name}`);
const keyHint = field("api-key-hint");
const badge = page.locator("[data-key-badge]");
const status = page.locator("[data-admin-llm-status]");
const lock = unlocked => page.evaluate(value => window["demo"].lock(value), unlocked);
const reply = (name, index) => page.evaluate(([name, index]) => window["demo"].respond(name, index), [name, index]);
const requests = () => page.evaluate(() => window["demo"].requests.map(r => r.method));
const radio = name => page.locator(`[data-model-source="${name}"]`);
const notice = page.locator("[data-model-action-status]");
async function waiting(method) {
  await page.waitForFunction(m => {
    const r = window["demo"].requests.at(-1);
    return r?.method === m && !!r.reply;
  }, method);
  return (await requests()).length - 1;
}
async function loaded(name) {
  await field("save").and(page.locator(":enabled")).waitFor();
  assert.equal(await field("model").inputValue(), name);
  assert.equal(await field("base-url").inputValue(), `https://${name}.invalid/v1`);
  assert.equal(await field("transcribe-model").inputValue(), `${name}-pdf`);
  assert.ok(await page.evaluate(() => window["demo"].same() && window["demo"].clean()));
}
async function unlock(name) {
  const before = (await requests()).length;
  await lock(true);
  await waiting("GET");
  await page.evaluate(() => { window["demo"].remember(); window["demo"].session.refresh(); });
  assert.equal((await requests()).length, before + 1);
  await reply(name);
  await loaded(name);
}
async function selection() {
  await field("model").focus();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Shift+ArrowRight");
}
async function assertDraft() {
  assert.ok(await field("model").evaluate(input => document.activeElement === input && input.selectionStart === 0 && input.selectionEnd === 2 && input.value === "draft"));
  assert.ok(await page.evaluate(() => window["demo"].same() && window["demo"].retained() && window["demo"].clean()));
  assert.ok(!(await status.innerText()).includes("private.invalid"));
}
async function checkSourceKeys() {
  const current = page.locator('[data-model-source][aria-checked="true"]');
  const finish = ok => page.evaluate(value => window["demo"].finish(value), ok);
  const calls = () => page.evaluate(() => window["demo"].switches);
  async function selected(name) {
    assert.equal(await current.getAttribute("data-model-source"), name);
    assert.equal(await page.locator('[data-model-source][tabindex="0"]').getAttribute("data-model-source"), name);
  }
  await page.goto(url);
  await page.waitForFunction(() => !!window["demo"]?.original);
  await page.keyboard.press("Tab");
  assert.ok(await page.locator("#admin [data-settings-unlock]").evaluate(el => el === document.activeElement));
  await page.keyboard.press("Tab");
  assert.ok(await radio("byok").evaluate(el => el === document.activeElement));
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement?.id), "byok-clear-credentials");
  await page.keyboard.press("Shift+Tab");
  assert.ok(await radio("byok").evaluate(el => el === document.activeElement));
  await page.fill("#browser-input", "private draft");
  await page.keyboard.press("ArrowLeft");
  await radio("byok").focus();
  await page.keyboard.press("End");
  await page.keyboard.press("Control+ArrowLeft");
  assert.equal(await calls(), 0);
  await page.keyboard.press("ArrowLeft");
  await selected("byok");
  assert.ok(await current.evaluate(el => el === document.activeElement));
  assert.ok(await radio("site").isDisabled());
  assert.ok(await page.locator("#byok-clear-credentials").isDisabled());
  assert.ok(await page.locator("#browser-input").isEnabled());
  await page.keyboard.press("Home");
  await page.keyboard.press("Enter");
  assert.equal(await calls(), 1);
  await finish(false);
  await selected("byok");
  assert.equal(await page.inputValue("#browser-input"), "private draft");
  for (const [key, value] of [["ArrowUp", "site"], ["ArrowRight", "byok"], ["ArrowDown", "site"], ["ArrowLeft", "byok"], ["Home", "site"], ["End", "byok"]]) {
    await page.keyboard.press(key);
    await finish(true);
    await selected(value);
    assert.ok(await current.evaluate(el => el === document.activeElement), key);
  }
  await page.keyboard.press("Home");
  await page.click("#other");
  await finish(true);
  await selected("site");
  await page.evaluate(() => window["demo"].external("byok"));
  await selected("byok");
  assert.equal(await page.evaluate(() => document.activeElement?.id), "other");
  assert.deepEqual(await requests(), []);
  await current.press("Home");
  await lock(true);
  await finish(true);
  await selected("byok");
  assert.ok(await current.isEnabled());
  assert.ok(await current.evaluate(el => el === document.activeElement));
  await current.press("Home");
  await page.evaluate(() => window["demo"].closeModel());
  await page.focus("#other");
  await finish(true);
  assert.equal(await page.evaluate(() => document.activeElement?.id), "other");
  await selected("byok");
}
try {
  for (const zh of [true, false]) {
    await page.goto(url + (zh ? "?zh" : ""));
    await page.waitForFunction(() => !!window["demo"]?.original);
    assert.equal(await page.getByRole("radiogroup", { name: zh ? "模型来源" : "Model source" }).count(), 1);
    assert.deepEqual(await requests(), []);
    await lock(true);
    await waiting("GET");
    await page.evaluate(() => { window["demo"].remember(); window["demo"].session.refresh(); });
    assert.equal(await page.locator("#admin-llm-form input:disabled").count(), 5);
    assert.ok(await field("save").isDisabled());
    assert.ok(await keyHint.isHidden());
    assert.equal(await field("api-key").getAttribute("aria-describedby"), null);
    assert.ok(!(await field("form").innerText()).includes("·"));
    await reply("bad");
    await field("retry").waitFor();
    assert.equal(await field("retry").innerText(), zh ? "重试" : "Retry");
    assert.equal(await status.innerText(), zh ? "无法加载服务端模型配置。" : "Could not load server model configuration.");
    assert.ok(await field("retry").isEnabled() && await field("save").isDisabled());
    await field("retry").click();
    await waiting("GET");
    assert.deepEqual(await requests(), ["GET", "GET"]);
    await reply("initial");
    await loaded("initial");
    assert.equal(await badge.innerText(), "••••", "an invalid mask must never be shown");
    const source = zh ? "网页配置" : "Web override";
    assert.equal((await field("form").innerText()).split(source).length, 2, "show the source only once");
    const keep = zh ? "留空将保留现有密钥。" : "Leave blank to keep the existing key.";
    assert.equal(await keyHint.innerText(), keep);
    const clear = field("form").getByRole("switch", { name: zh ? "清除已保存的 API 密钥" : "Clear saved API key" });
    await clear.press("Space");
    assert.ok(await clear.isChecked());
    assert.equal(await keyHint.innerText(), zh ? "保存后将清除现有密钥。" : "Saving will remove this key.");
    await field("api-key").fill("fixture-replacement");
    assert.ok(!(await clear.isChecked()));
    assert.equal(await keyHint.innerText(), keep);
    await field("api-key").clear();
    assert.deepEqual(await requests(), ["GET", "GET"]);
    if (zh) {
      await lock(false);
      await unlock("env");
      assert.equal(await badge.innerText(), "未配置密钥");
      assert.ok(await field("clear-key").isHidden());
    }
  }
  await field("model").fill("draft");
  await page.evaluate(() => window["demo"].fill());
  for (const [button, method, response] of [["test", "POST", "bad"], ["save", "PUT", "bad"], ["test", "POST", "test"]]) {
    await selection();
    await field(button).click();
    await waiting(method);
    assert.ok(await field("save").isDisabled() && await field("test").isDisabled());
    await page.evaluate(() => window["demo"].session.refresh());
    await reply(response);
    await field("save").and(page.locator(":enabled")).waitFor();
    assert.equal(await status.innerText(), response === "test" ? "Connection succeeded." : method === "POST" ? "Could not reach the model upstream." : "Failed to write configuration on the server.");
    await assertDraft();
  }
  await field("api-key-toggle").click();
  await field("save").click();
  await waiting("PUT");
  await page.click("#other");
  await reply("saved");
  await loaded("saved");
  assert.equal(await page.evaluate(() => document.activeElement?.id), "other");
  assert.deepEqual(await requests(), ["GET", "GET", "POST", "PUT", "POST", "PUT"]);
  assert.ok(await page.evaluate(() => window["demo"].requests.slice(2).every(r => r.matches && (r.method === "POST" ? r.testPath : !r.testPath && r.verify === false))));
  assert.ok(await field("api-key").evaluate(input => !input.value && input.type === "password"));
  assert.equal(await field("api-key").getAttribute("aria-describedby"), "admin-llm-api-key-hint");
  assert.equal(await badge.innerText(), "••••1234");
  assert.ok(await keyHint.isVisible());
  assert.equal(await field("clear-key").isDisabled(), false);
  await field("api-key-toggle").click();
  await page.locator('label[for="admin-llm-clear-key"]').click();
  assert.ok(await field("clear-key").isChecked());
  await field("reset").click();
  await waiting("DELETE");
  await reply("env");
  await loaded("env");
  assert.ok(await field("reset").isHidden() && !(await field("clear-key").isChecked()));
  assert.equal(await field("clear-key").isDisabled(), true);
  assert.equal(await field("api-key").getAttribute("aria-describedby"), null);
  assert.ok(await keyHint.isHidden());
  assert.equal(await badge.innerText(), "No key configured");
  assert.equal(await field("api-key-toggle").getAttribute("aria-pressed"), "false");
  assert.equal(await page.locator("#admin-llm-form [aria-hidden=true] input").count(), 0);
  console.log("Retry EN/ZH, actual POST/PUT payload match, focus, selection, redaction, save and reset passed");

  for (const [method, button] of [["GET", ""], ["PUT", "save"], ["POST", "test"], ["DELETE", "reset"]]) {
    if (!button) { await lock(false); await lock(true); }
    else await field(button).click();
    const index = await waiting(method);
    await lock(false);
    assert.equal(await field("form").count(), 0);
    assert.ok(await page.evaluate(i => window["demo"].requests[i].signal.aborted, index));
    await unlock(`fresh-${method}`);
    await reply("obsolete", index);
    await loaded(`fresh-${method}`);
  }
  await page.evaluate(() => { window["demo"].holdRefresh = true; });
  await field("save").click();
  await waiting("PUT");
  await reply("before-lock");
  await page.waitForFunction(() => !!window["demo"].releaseRefresh);
  await page.evaluate(() => { window["demo"].holdRefresh = false; });
  await lock(false);
  await unlock("new-session");
  await page.evaluate(() => window["demo"].releaseRefresh());
  await loaded("new-session");
  await field("reset").click();
  const index = await waiting("DELETE");
  await page.evaluate(() => { const d = window["demo"]; d.dispose(); d.mount(); d.remember(); });
  await waiting("GET");
  await reply("remounted");
  await reply("obsolete", index);
  await loaded("remounted");
  assert.ok(await page.evaluate(i => window["demo"].requests[i].signal.aborted, index));
  console.log("GET/POST/PUT/DELETE aborted, fresh values after four re-unlocks, delayed refresh and unmount passed");

  await page.fill("#browser-input", "draft");
  assert.ok(await page.locator("#byok-clear-local-answers").isHidden());
  await page.evaluate(() => window["demo"].external("byok"));
  for (const target of ["site", "byok"]) {
    await radio(target).click();
    assert.ok(await radio(target).isDisabled());
    assert.equal(await notice.textContent(), "");
    assert.ok(!(await notice.evaluate(node => node.classList.contains("valid"))));
    await page.evaluate(() => window["demo"].finish(false));
    await notice.filter({hasText:"Switch refused"}).waitFor();
    assert.equal(await radio(target).getAttribute("aria-checked"), "false");
    assert.ok(await page.locator('[data-model-source][aria-checked="true"]').evaluate(el => el === document.activeElement));
    if (target === "site") {
      assert.equal(await page.evaluate(() => window["demo"].byokMounts), 1);
      assert.ok(await page.evaluate(() => { const d = window["demo"]; return d.original.isConnected && d.original === document.querySelector("#browser-input") && d.original.value === "draft"; }));
      await page.click("#byok-clear-credentials");
      await notice.filter({hasText:"Browser credentials cleared."}).waitFor();
      assert.ok(await page.evaluate(() => window["demo"].original.isConnected && !window["demo"].original.value));
      await page.evaluate(() => window["demo"].external("site"));
      assert.equal(await page.locator("#open-server-model-settings").count(), 0);
      await lock(false);
      assert.ok(await page.locator("[data-site-model-status] [data-settings-unlock]").isVisible());
    }
  }
  await radio("byok").click();
  await page.evaluate(() => window["demo"].finish(true));
  await page.locator("#browser-input").waitFor();
  assert.equal(await radio("byok").getAttribute("aria-checked"), "true");
  assert.equal(await page.evaluate(() => window["demo"].byokMounts), 2);
  await page.evaluate(() => window["demo"].closeModel());
  assert.equal(await page.evaluate(() => window["demo"].sources.size), 0);
  await checkSourceKeys();
  assert.equal(errors, 0);
  console.log("BYOK mounted once through lock cycles, both failure directions, clear actions, external commit and unsubscribe passed");
} finally {
  await browser.close();
  await new Promise(resolve => server.close(() => resolve(undefined)));
}

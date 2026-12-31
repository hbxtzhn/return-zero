/** @protects Direct local editing without credentials and owner-selected passwords on public deployments. */
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { startServerHost, startMockUpstream, TEST_ADMIN_KEY } from "../support/server-host.mjs";

const browser = await chromium.launch();
const upstream = await startMockUpstream();
const errors = [];
async function open(host) {
  const page = await browser.newPage({ locale: "zh-CN" });
  page.on("pageerror", error => errors.push(error.name));
  await page.goto(host.baseUrl);
  return page;
}
async function settings(page) {
  await page.click("#t-settings");
  await page.click("#settings-nav-server");
  await page.locator("[data-server-lock]").waitFor();
}
async function unlock(page, password) {
  await page.click("#t-lock");
  await page.fill("#unlock-key", password);
  await page.click("#unlock-submit");
  await page.locator("body.rh-admin").waitFor();
}
let host;
try {
  host = await startServerHost({ env: { RETURN_ZERO_LOCAL: "1", ADMIN_KEY: "", LLM_BASE_URL: upstream.baseUrl } });
  const local = await open(host);
  await local.locator("body.rh-admin #t-new").waitFor();
  assert.equal(await local.locator("#t-lock").count(), 0);
  await settings(local);
  assert.equal(await local.innerText("[data-server-lock]"), "本机免密");
  assert.equal(await local.locator("#admin-password-edit").count(), 0);
  await local.keyboard.press("Escape");
  await local.click("#t-new");
  await local.fill("#composer-input", "# 本机文档\n\n不需要输入密码。\n\n验证本机保存。");
  await local.click("#composer-primary");
  await local.locator(".card.root", { hasText: "验证本机保存" }).waitFor();
  await local.reload();
  await local.locator("body.rh-admin .card.root", { hasText: "验证本机保存" }).waitFor();
  assert.equal(await local.evaluate(() => localStorage.getItem("rh-admin-key")), null);
  await local.goto(host.baseUrl + "/add");
  await local.locator("#capture-url").waitFor();
  await local.close();
  await host.close();

  host = await startServerHost({ env: { LLM_BASE_URL: upstream.baseUrl } });
  const owner = await open(host);
  await settings(owner);
  assert.equal(await owner.locator("#admin-password-edit").count(), 0);
  await owner.keyboard.press("Escape");
  await unlock(owner, TEST_ADMIN_KEY);
  const other = await open(host);
  await unlock(other, TEST_ADMIN_KEY);
  await settings(owner);
  assert.equal(await owner.innerText("#admin-password-edit"), "修改管理密码");
  await owner.click("#admin-password-edit");
  const password = "本地合成的测试口令-2026";
  await owner.fill("#admin-password-new", password);
  await owner.fill("#admin-password-confirm", "different");
  await owner.click("#admin-password-save");
  await owner.locator("#admin-password-form [role=status]", { hasText: "不一致" }).waitFor();
  await owner.fill("#admin-password-confirm", password);
  await owner.click("#admin-password-save");
  await owner.locator("[data-server-lock]", { hasText: "密码已修改" }).waitFor();
  assert.equal(await owner.locator("#admin-password-new").count(), 0);
  assert.ok(await owner.evaluate(p => !JSON.stringify(localStorage).includes(p) && !document.body.innerHTML.includes(p), password));
  await owner.reload();
  await owner.locator("body.rh-admin #t-new").waitFor();
  await other.reload();
  await other.locator("body.rh-visitor").waitFor();
  await unlock(other, password);
  await owner.click("#t-lock");
  await owner.locator("body.rh-visitor").waitFor();
  await unlock(owner, password);
  assert.deepEqual(errors, []);
  console.log("local editing, public password rotation, saved login and revocation passed");
} finally {
  await browser.close();
  await host?.close();
  await upstream.close();
}

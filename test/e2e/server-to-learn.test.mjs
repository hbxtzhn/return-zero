/** @protects the to-learn group in the document list: agent topics and saved links wait there, it folds and remembers it, opening a document costs no model call and leaves the version agents check unchanged, asking moves it to the others, and branch marks stay on their words after an agent edits the text. */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";
import { buildHole } from "../support/knowledge-fixtures.mjs";
import { connectMcp } from "../support/mcp-client.mjs";
import { TEST_ADMIN_KEY, startMockUpstream, startServerHost } from "../support/server-host.mjs";
import { ROOT } from "../support/web-app-harness.mjs";

const SHOTS = process.env.RABBITHOLE_SHOTS_DIR || path.join(ROOT, "test-artifacts", "server-to-learn");
await fs.mkdir(SHOTS, { recursive: true });

const AGENT_TOKEN = "test-agent-".repeat(4);
const upstream = await startMockUpstream();
const host = await startServerHost({ env: { LLM_BASE_URL: upstream.baseUrl, AGENT_TOKEN } });
const agent = await connectMcp(host.baseUrl, AGENT_TOKEN);
const browser = await chromium.launch();

try {
  const studied = buildHole({ title: "操作系统的内存管理", markdown: "分页把内存切成固定大小的块。" });
  const marked = buildHole({
    title: "红黑树", markdown: "插入后，红黑树会旋转。",
    branches: [{ quote: "红黑树", title: "定义", question: "这是什么？", markdown: "一种平衡树。" }],
  });
  const saved = buildHole({ title: "以前保存的网页", markdown: "网页正文。", tags: ["待读"] });
  for (const hole of [studied, marked, saved]) await host.storage.saveHole(hole);
  const answer = await agent.done("create_document", {
    title: "向量索引入门", markdown: "向量索引用来找相近的内容。\n\n来源：[示例](https://example.com/a)", tags: ["数据库"],
  });
  const topic = { document_id: new URL(String(answer.split("\n").at(-1))).pathname.slice(1) };
  const target = { document_id: marked.hole_id, card_id: marked.root_id };
  const { title, version } = await agent.read("read_document", target);
  await agent.done("update_card", { ...target, current_title: title, version, markdown: "先看 **背景** & 约定。\n\n插入后，红黑树会变色。" });

  const context = await browser.newContext({ viewport: { width: 1280, height: 820 }, locale: "zh-CN" });
  await context.addInitScript((key) => localStorage.setItem("rh-admin-key", key), TEST_ADMIN_KEY);
  const page = await context.newPage();
  /** @type {string[]} */
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto(host.baseUrl, { waitUntil: "networkidle" });
  await page.click("#t-rail");
  const head = page.locator("#rail-list > button.rail-head");
  await head.waitFor();
  let list = await groups(page);
  assert.deepEqual(list.waiting.sort(), [saved.hole_id, topic.document_id].sort(), "new topics and older saved links wait together");
  assert.deepEqual(list.others.sort(), [studied.hole_id, marked.hole_id].sort());
  assert.match(await head.innerText(), / · 2$/);
  await page.screenshot({ path: path.join(SHOTS, "list.png") });

  await head.click();
  assert.equal(await head.getAttribute("aria-expanded"), "false");
  assert.equal((await groups(page)).waiting.length, 0);
  await page.screenshot({ path: path.join(SHOTS, "list-folded.png") });
  await page.reload({ waitUntil: "networkidle" });
  await page.click("#t-rail");
  assert.equal(await head.getAttribute("aria-expanded"), "false", "a folded group stays folded");
  await head.click();

  const unread = await agent.read("read_document", topic);
  assert.equal(unread.items.at(0).seen_at, null);
  await page.locator(`.rail-row[data-hole="${topic.document_id}"] .rail-open`).click();
  await page.locator(".card.root .doc-content[data-node-id]").waitFor();
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(SHOTS, "topic.png") });
  assert.equal(await page.locator(".card[data-id]").count(), 1, "a topic opens as one ordinary card");
  assert.equal(await page.locator(".provider-error").count(), 0);
  assert.equal(upstream.calls.length, 0, "opening a topic never calls the model");
  assert.equal((await groups(page)).waiting.length, 2, "reading alone does not move it");
  await page.locator(".card.root .doc-content[data-node-id]").click({ position: { x: 12, y: 12 } });
  let read = await agent.read("read_document", topic);
  for (let tries = 0; !read.items.at(0).seen_at && tries < 50; tries += 1) {
    await page.waitForTimeout(100);
    read = await agent.read("read_document", topic);
  }
  assert.ok(read.items.at(0).seen_at, "looking at a card is noted");
  assert.equal(read.version, unread.version, "looking at a card does not make an agent's reading stale");

  await page.locator(".card.root .nc-handle").evaluate((button) => /** @type {HTMLElement} */ (button).click());
  await page.locator(".card.root .card-composer textarea").fill("HNSW 为什么快？");
  await page.keyboard.press("Enter");
  await page.waitForFunction((id) => {
    const rows = [...document.querySelectorAll("#rail-list > *")];
    const recent = rows.findIndex((row) => row.matches("div.rail-head"));
    return rows.findIndex((row) => /** @type {HTMLElement} */ (row).dataset.hole === id) > recent;
  }, topic.document_id);
  await page.getByText("Streamed from the mock upstream.").first().waitFor();
  assert.equal(upstream.calls.length, 1);
  assert.deepEqual((await groups(page)).waiting, [saved.hole_id], "asking moves the document to the others");
  const stored = await host.storage.loadHole(topic.document_id);
  assert.deepEqual(stored.nodes.at(0).extensions.tags, ["数据库"], "its other tags stay");
  await page.screenshot({ path: path.join(SHOTS, "asked.png") });

  await page.locator(`.rail-row[data-hole="${marked.hole_id}"] .rail-open`).click();
  await page.locator(".card.root .doc-content").getByText("变色").waitFor();
  assert.equal(await page.locator(`.card.root [data-child="${marked.nodes.at(1).id}"]`).first().textContent(), "红黑树", "the mark is still on its words");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(host.baseUrl, { waitUntil: "networkidle" });
  await page.click("#t-rail");
  await head.waitFor();
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(SHOTS, "phone.png") });
  assert.deepEqual(errors, []);
  console.log("to-learn group verification passed");
} finally {
  await browser.close();
  await agent.close();
  await host.close();
  await upstream.close();
  await fs.rm(host.dataDir, { recursive: true, force: true });
}

/** @param {import("playwright").Page} page @returns {Promise<{ waiting: string[], others: string[] }>} */
function groups(page) {
  return page.evaluate(() => {
    /** @type {{ waiting: string[], others: string[] }} */
    const out = { waiting: [], others: [] };
    let group = out.others;
    for (const row of document.querySelectorAll("#rail-list > *")) {
      if (row.matches("button.rail-head")) group = out.waiting;
      else if (row.matches("div.rail-head")) group = out.others;
      else group.push(String(/** @type {HTMLElement} */ (row).dataset.hole));
    }
    return out;
  });
}

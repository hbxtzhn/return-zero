/** @protects Per-pane draft ownership, navigation, technical reading controls and source-preserving expansion. */
import assert from "node:assert/strict";
import { waitForAsync } from "../support/wait-for-async.mjs";
import path from "node:path";
import { bootWebApp } from "../support/web-app-harness.mjs";
import { buildHole, importHoles } from "../support/knowledge-fixtures.mjs";
import { corsHeaders, routeProvider, seedConfiguredOpenRouter } from "../support/provider-mock.mjs";
import { ATTENTION_PDF_TWO_PAGE_PATH } from "../support/attention-pdf.mjs";

const app = await bootWebApp();
const context = await app.browser.newContext({ locale: "zh-CN", viewport: {width: 1440, height: 900}, reducedMotion: "reduce" });
const errors = [], calls = [];
const shots = process.env.RABBITHOLE_SHOTS_DIR;
async function scenario() {
  const page = await context.newPage();
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(8000);
  await routeProvider(page, { streams: [["TITLE: 工具示例\n", "这是工具示例。"]], onProviderCall: body => calls.push(body) });
  await page.goto(app.baseUrl, {waitUntil: "networkidle"});
  return page;
}
async function openReader(page, doc) {
  await importHoles(page, [doc]);
  await page.evaluate(() => window.__rabbitholeTest.waitForCanvasViewSettled());
  await page.locator(".card.root .card-expand").evaluate(button => button.click());
  await page.locator(".reader-pane.current .doc-content").waitFor();
  await page.evaluate(() => document.fonts.ready);
}
async function shot(page, name) {
  if (shots) await page.screenshot({path: path.join(shots, name + ".png")});
}
async function drafts() {
  const page = await scenario();
  const doc = buildHole({title:"MCP 的基本结构",markdown:"## 工具与资源\n\n客户端从资源中读取内容，也可以发起工具调用。\n\n选中需要了解的概念，阅读旁边的解释。",branches:[
    {title:"什么时候该用工具？",quote:"工具调用",question:"怎么区分？",markdown:"## 先看谁决定调用\n\n工具也可以只读。"}
  ]});
  await openReader(page, doc);
  const left = page.locator(`.reader-pane[data-node-id="${doc.root_id}"]`);
  const right = page.locator(`.reader-pane[data-node-id="${doc.nodes[1].id}"]`);
  await left.locator("mark[data-child]").first().click();
  const field = page.locator("#composer-text");
  await right.locator("#composer-text").waitFor();
  await field.fill("只读工具可以举个例子吗？");
  await field.evaluate(el => el.setSelectionRange(2,4));
  await left.locator("p").last().click();
  assert.equal(await field.inputValue(), "");
  await field.fill("左侧未提交的草稿");
  await right.locator("p").first().click();
  assert.deepEqual(await field.evaluate(el => [el.value,el.selectionStart,el.selectionEnd]), ["只读工具可以举个例子吗？",2,4]);
  await shot(page, "two-panes");
  await field.press("Enter");
  await waitForAsync(page, async () => (await window.__rabbitholeTest.readStoredHole()).nodes.length === 3);
  const saved = await page.evaluate(() => window.__rabbitholeTest.readStoredHole());
  assert.equal(saved.nodes.at(-1).parent_id, doc.nodes[1].id);
  assert.doesNotMatch(JSON.stringify([saved,calls]), /左侧未提交/);
  await page.keyboard.press("Escape");
  await left.locator("p").last().click();
  assert.equal(await field.inputValue(), "左侧未提交的草稿");
  await page.click("#reader-restore");
  await page.locator(".card.root .card-expand").evaluate(button => button.click());
  assert.equal(await field.inputValue(), "左侧未提交的草稿");
  await page.close();
}
async function outline() {
  const page = await scenario();
  const paragraph = "客户端发现工具，核对输入参数，然后通过服务器发起调用。";
  const chapter = title => `${title}\n\n${(paragraph + "\n\n").repeat(14)}`;
  const markdown = "# 接口指南\n\n" + chapter("## 建立连接") + chapter("### 可用工具") + chapter("## 调用流程") + "```py\n# comment\n```";
  const doc = buildHole({title:"接口指南", markdown});
  await openReader(page, doc);
  const pane = page.locator(".reader-pane.current");
  const title = pane.locator(".pane-title");
  assert.equal(await pane.locator(".doc-content h1").isVisible(), false);
  assert.equal(await title.innerText(), "接口指南");
  assert.ok((await pane.locator(".reader-col").boundingBox()).width <= 720);
  await title.click();
  const items = page.locator(".reading-sections button");
  assert.deepEqual(await items.allTextContents(), ["建立连接", "可用工具", "调用流程"]);
  await shot(page, "outline");
  await items.nth(2).click();
  await page.waitForFunction(() => document.querySelector(".reader-pane.current .pane-scroll").scrollTop > 500);
  await title.press("Enter");
  assert.equal(await page.locator(".reading-sections [aria-current]").innerText(), "调用流程");
  await page.keyboard.press("Escape");
  assert.equal(await page.locator(".reading-outline").count(), 0);
  assert.ok(await pane.isVisible());
  await page.setViewportSize({width:390,height:844});
  await title.click();
  const rect = await page.locator(".reading-outline").boundingBox();
  assert.ok(Math.abs(rect.y + rect.height - 844) < 2);
  await shot(page, "outline-mobile");
  await page.keyboard.press("Escape");
  assert.equal(await page.evaluate(async () => (await window.__rabbitholeTest.readStoredHole()).nodes[0].markdown), markdown);
  await page.close();
}
async function blocks() {
  const page = await scenario();
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {value:{writeText: async text => {window.__copy = text;}}});
  });
  await page.reload({waitUntil:"networkidle"});
  const source = "const toolName = '" + "calendar_".repeat(24) + "';\nconsole.log(toolName);";
  const doc = buildHole({title:"技术示例",markdown:["## 调用示例", "```js\n" + source + "\n```", "| 类型 | 示例 |\n| --- | --- |\n| 工具 | 搜索 |", "$$\nx^2 + y^2\n$$"].join("\n\n")});
  await openReader(page,doc);
  const root = page.locator(".reader-pane.current .doc-content");
  const viewer = page.locator(".reading-viewer");
  const expand = async label => {
    await root.getByRole("button",{name:label}).click();
    await viewer.waitFor();
  };
  await page.setViewportSize({width:390,height:844});
  assert.equal(await root.locator("pre code").evaluate(el=>getComputedStyle(el).whiteSpace), "pre");
  const unobstructed = await root.locator(".reading-block").evaluateAll(blocks => blocks.map(block => {
    const content = block.querySelector("pre code, table, .katex-display").getBoundingClientRect();
    const button = block.querySelector(".reading-expand").getBoundingClientRect();
    return content.right <= button.left || content.top >= button.bottom;
  }));
  assert.deepEqual(unobstructed, [true,true,true], "touch controls leave the code, table and formula visible");
  await page.setViewportSize({width:1440,height:900});
  await expand("展开表格");
  assert.equal(await viewer.locator("th").first().evaluate(el => getComputedStyle(el).position), "sticky");
  await page.keyboard.press("Escape");
  assert.equal(await viewer.count(),0);
  await expand("展开公式");
  await viewer.locator("[data-copy]").click();
  assert.equal(await page.evaluate(()=>window.__copy.trim()), "x^2 + y^2");
  await viewer.locator("[data-close]").click();
  await expand("展开代码");
  await viewer.locator("[data-wrap]").click();
  await viewer.locator("[data-copy]").click();
  assert.equal(await page.evaluate(()=>window.__copy),source);
  assert.equal(await viewer.locator("pre").evaluate(el=>getComputedStyle(el).whiteSpace),"pre-wrap");
  await shot(page,"code");
  await viewer.locator("pre code").evaluate(code=>{
    const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
    while(walker.nextNode()) {
      const text = walker.currentNode;
      const index = text.textContent.indexOf("toolName");
      if(index < 0) continue;
      const range = new Range();
      range.setStart(text,index); range.setEnd(text,index+8);
      getSelection().removeAllRanges(); getSelection().addRange(range);
      code.dispatchEvent(new MouseEvent("mouseup", {bubbles:true}));
      return;
    }
    throw Error("Missing code text");
  });
  await page.locator("#ask.visible").waitFor();
  await page.fill("#ask-text", "这里是什么？");
  await page.press("#ask-text", "Enter");
  await viewer.waitFor({state:"detached"});
  await waitForAsync(page, async () => (await window.__rabbitholeTest.readStoredHole()).nodes.length === 2);
  const saved = await page.evaluate(()=>window.__rabbitholeTest.readStoredHole());
  assert.equal(saved.nodes[1].parent_id, doc.root_id);
  assert.equal(saved.nodes[1].origin.selected_text, "toolName");
  assert.equal(saved.nodes[0].markdown, doc.nodes[0].markdown);
  assert.equal(await page.locator(".reader-pane pre mark[data-child]").first().textContent(),"toolName");
  await page.close();
}
async function failedDraft() {
  const page = await scenario();
  const doc = buildHole({title:"原文",markdown:"第一段原文。"});
  await openReader(page, doc);
  let release = () => {};
  const hold = new Promise(resolve => { release = () => resolve(undefined); });
  await page.route("**/chat/completions", async route => {
    if (route.request().method() === "OPTIONS") return route.fulfill({status:204,headers:corsHeaders()});
    await hold;
    await route.fulfill({status:400,headers:corsHeaders(),contentType:"application/json",body:JSON.stringify({error:{message:"test rejection"}})});
  });
  const field = page.locator("#composer-text");
  await field.fill("请求失败也要保留");
  await field.press("Enter");
  await page.locator(".reader-pane.current .loading").waitFor();
  release();
  await page.locator(".reader-pane.current .provider-error").waitFor();
  await page.locator(`.reader-pane[data-node-id="${doc.root_id}"] p`).first().click();
  await page.waitForFunction(() => document.querySelector("#composer-text").value === "请求失败也要保留");
  await page.close();
}
async function pdfOutline() {
  const page = await scenario();
  await page.setInputFiles("#file-md",ATTENTION_PDF_TWO_PAGE_PATH);
  await page.locator('.card.root .rh-pdf-page[data-page="2"]').waitFor({state:"attached"});
  await page.locator(".card.root .card-expand").evaluate(button => button.click());
  await page.locator("#tb-document .pdf-bookmarks").click();
  await shot(page,"bookmarks");
  await page.locator(".reading-sections button",{hasText:"Background"}).first().click();
  await page.waitForFunction(() => {
    const el=document.querySelector('.reader-pane .rh-pdf-page[data-page="2"]');
    return el && Math.abs(el.getBoundingClientRect().top-el.closest('.rh-pdf-scroll').getBoundingClientRect().top)<40;
  });
  await page.close();
}
async function keyboard() {
  const page = await scenario();
  await page.setViewportSize({width:390,height:844});
  await openReader(page, buildHole({title:"软键盘",markdown:"一段用于检查输入框的文字。\n\n".repeat(60)}));
  const field = page.locator("#composer-text");
  await field.fill("正文下方输入");
  const layout = await page.evaluate(() => {
    const el = document.querySelector("#composer-text");
    const pane = el.closest(".pane-scroll");
    pane.scrollTop = pane.scrollHeight;
    const before = pane.scrollTop;
    Object.defineProperty(window.visualViewport, "height", { configurable:true, value:420 });
    window.visualViewport.dispatchEvent(new Event("resize"));
    const bottom = el.getBoundingClientRect().bottom;
    Reflect.deleteProperty(window.visualViewport,"height");
    window.visualViewport.dispatchEvent(new Event("resize"));
    return {before, after:pane.scrollTop, bottom};
  });
  assert.ok(layout.bottom <= 420, JSON.stringify(layout));
  assert.ok(Math.abs(layout.before-layout.after) <= 1, JSON.stringify(layout));
  await page.close();
}
try {
  await seedConfiguredOpenRouter(context);
  await pdfOutline();
  await keyboard();
  await failedDraft();
  await drafts();
  await outline();
  await blocks();
  assert.deepEqual(errors, []);
} finally { await app.close(); }

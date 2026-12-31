/** @protects import_link: one document per link and a fresh one after deletion, X articles with images and formatting, X threads read to their end, refused pages and PDFs read through Jina but never pages for members, and nothing saved unless the whole original was read in time. */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import { JSDOM } from "jsdom";
import { renderMarkdownToHtml } from "../../src/core/markdown.js";
import { createAgentApi } from "../../src/server/agent-api.js";
import { createLinkImporter } from "../../src/server/import-link.js";
import { createLinkReader, LinkReadError, postId } from "../../src/server/link-reader.js";
import { connectMcp } from "../support/mcp-client.mjs";
import { startServerHost } from "../support/server-host.mjs";

const AGENT_TOKEN = "test-agent-".repeat(4);
const XREAD_TOKEN = "test-xread-token";
const X = ["https:", "x.com"].join("//");
const HTML = "text/html; charset=utf-8";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const LONG = "This paragraph is long enough that a reader-mode extractor treats the page as an article rather than navigation chrome, and it keeps going for a while so the character threshold is met comfortably.";

/** @type {string[]} */
const visits = [];
const site = http.createServer((req, res) => {
  const address = String(req.url);
  visits.push(address);
  /** @param {number} status @param {string} type @param {string | Buffer} body @param {Record<string, string>} [headers] */
  const send = (status, type, body, headers = {}) => {
    res.writeHead(status, { "Content-Type": type, ...headers });
    res.end(body);
  };
  switch (address) {
    case "/post?page=1": return send(200, HTML, `<html><head><title>缓存一致性</title></head><body><article><h1>缓存一致性</h1><p>先删缓存。${LONG}</p><p><img src="/one.png" alt="图"></p><p>${LONG}</p></article></body></html>`);
    case "/cover.png": case "/one.png": return send(200, "image/png", PNG);
    case "/refused": return send(403, HTML, "Forbidden");
    case "/shell": case "/checked": return send(200, HTML, "<html><body><div id=\"root\"></div></body></html>");
    case "/paper.pdf": return send(200, "application/pdf", "%PDF-1.7");
    case "/private": return send(401, HTML, "Sign in");
    case "/paid": return send(402, HTML, "Pay");
    case "/members": return send(302, HTML, "", { Location: "/account/login" });
    case "/account/login": return send(200, HTML, `<html><body><p>${LONG}</p></body></html>`);
    default: return send(404, HTML, "not found");
  }
});
await new Promise((resolve) => site.listen(0, "127.0.0.1", () => resolve(undefined)));
const SITE = `http://127.0.0.1:${/** @type {import("node:net").AddressInfo} */ (site.address()).port}`;

/** @param {string} id @param {string} text @param {object} [extra] */
const post = (id, text, extra = {}) => ({ id, text, created_at: "Fri Nov 06 06:49:37 +0000 2026", author: { name: "艾米", screen_name: "amy" }, ...extra });
const first = post("123", "第一条\n第二行", { media: { photos: [{ url: `${SITE}/one.png` }] } });
const second = post("124", "第二条", { quote: { text: "被引用", author: { screen_name: "cat" } } });
const third = post("125", "第三条");
const stranger = { ...post("126", "别人插话"), author: { name: "B", screen_name: "bob" } };
/** @param {number} key */
const atomic = (key) => ({ type: "atomic", text: " ", entityRanges: [{ offset: 0, length: 1, key }] });
const literal = "1. $x$ *原样* _文字_ [标签](地址) <sup> &copy; #";
const story = post("210", `${X}/i/article/999`, { article: {
  title: "花园日记", id: "999", cover_media: { media_info: { original_img_url: `${SITE}/cover.png` } },
  media_entities: [
    { media_id: "55", media_info: { __typename: "ApiImage", original_img_url: `${SITE}/one.png` } },
    { media_id: "56", media_info: { __typename: "ApiVideo" } },
  ],
  content: {
    blocks: [
      { type: "header-two", text: "早春" },
      { text: "前文“引号。”后文", inlineStyleRanges: [{ offset: 2, length: 5, style: "Bold" }] },
      atomic(0),
      { text: "甲乙丙丁戊", inlineStyleRanges: [{ offset: 0, length: 3, style: "Bold" }, { offset: 1, length: 3, style: "Italic" }],
        entityRanges: [{ offset: 1, length: 3, key: 1 }] },
      { text: "[甲] (乙)", entityRanges: [{ offset: 0, length: 7, key: 1 }] },
      { text: "南瓜冬瓜", inlineStyleRanges: [
        { offset: 0, length: 1, style: "Bold" }, { offset: 1, length: 1, style: "Bold" }, { offset: 2, length: 2, style: "Italic" },
      ] },
      { type: "future", text: literal, inlineStyleRanges: [null, { offset: -1, length: 999, style: "Bold" }],
        entityRanges: [{ offset: 0, length: 1, key: 2 }, { offset: 999, length: 3 }] },
      { text: "# 标记\n- 第二行" }, { type: "unordered-list-item", text: "花" }, { type: "unordered-list-item", text: "草" },
      { type: "code-block", text: "a\n  b\n```" }, atomic(3), atomic(4), atomic(5), atomic(6), atomic(99),
    ],
    entityMap: [
      { key: "0", value: { type: "MEDIA", data: { mediaItems: [{ mediaId: "55" }] } } },
      { key: "1", value: { type: "LINK", data: { url: `${SITE}/a [b](c)` } } },
      { key: "2", value: { type: "LINK", data: { url: "javascript:alert(1)" } } },
      { key: "3", value: { type: "TWEET", data: { tweetId: "789" } } },
      { key: "4", value: { type: "DIVIDER" } },
      { key: "5", value: { type: "MARKDOWN", data: { markdown: "嵌入内容" } } },
      { key: "6", value: { type: "MEDIA", data: { mediaItems: [{ mediaId: "missing" }, { mediaId: "56" }] } } },
    ],
  },
} });
const follow = post("211", "补充说明", { article: { title: "续篇", content: { blocks: [{ text: "更多花草" }] } } });
const last = post("212", "完结");
const empty = post("213", "只有摘要", { article: { content: { blocks: [null, { text: " " }] } } });
/** What FxTwitter knows, by the post asked for. @type {Record<string, any>} */
const threads = {
  123: { status: first, thread: [first, stranger, second] },
  124: { status: second, thread: [second, third] },
  125: { status: third, thread: [second, third] },
  200: { status: post("200", "预览", { article: { title: "长文标题" } }) },
  210: { status: story, thread: [story, follow, last] },
  212: { status: last, thread: [last] },
  213: { status: empty, thread: [story, empty] },
  300: { status: post("300", "接着说", { replying_to: { screen_name: "amy" } }) },
};
/** @param {object} [extra] */
const xread = (extra = {}) => ({ author: "amy", truncated: false, meta: { incomplete: ["quote_unavailable"] }, quoted: [],
  posts: [{ created_at: "2026-11-06T06:49:37.000Z", text: "长文正文", article_title: "长文标题" }], ...extra });
/** @type {Record<string, any>} */
const backups = {
  200: xread(),
  201: xread({ truncated: true }),
  202: xread({ posts: [{ created_at: "2026-11-06T06:49:37.000Z", text: " " }] }),
};
/** @param {string} title @param {string} [warning] */
const jina = (title, warning = "") => `Title: ${title}\n\nURL Source: x\n${warning}\nMarkdown Content:\n${"代读正文。".repeat(40)}`;

/** @type {string[]} */
const asked = [];
/** The outside services; the fixture site is fetched for real. @type {typeof fetch} */
const upstreamFetch = async (input, init) => {
  const url = new URL(String(input));
  const known = (/** @type {any} */ body) => (body ? Response.json(body) : new Response("{}", { status: 404 }));
  const id = String(url.pathname.split("/").at(-1));
  if (url.hostname === new URL(SITE).hostname) return fetch(input, init);
  asked.push(url.href);
  if (url.hostname === "api.fxtwitter.com") return known(threads[id]);
  if (url.hostname === "xread.test") {
    assert.equal(new Headers(init?.headers).get("authorization"), `Bearer ${XREAD_TOKEN}`);
    return known(backups[id]);
  }
  assert.equal(url.hostname, "r.jina.ai");
  assert.equal(new Headers(init?.headers).get("authorization"), null, "no token leaves for a public service");
  return new Response(id === "checked" ? jina("Just a moment...") : jina("代读的标题"), { headers: { "Content-Type": "text/plain; charset=utf-8" } });
};

const host = await startServerHost({
  env: { AGENT_TOKEN, FETCH_ALLOW_PRIVATE_ADDRESSES: "1", XREAD_URL: ["http:", "xread.test"].join("//"), XREAD_TOKEN }, upstreamFetch,
});
const agent = await connectMcp(host.baseUrl, AGENT_TOKEN);

try {
  await verifyPage();
  await verifyRelay();
  await verifyPosts();
  await verifyArticle();
  await verifyArticleSyntax();
  await verifyReaderAlone();
  await verifyDeadline();
  await verifyRecordingFailure(true);
  await verifyRecordingFailure(false);
  await verifyUncertainSave();
  console.log("import_link verification passed");
} finally {
  await agent.close();
  await host.close();
  site.closeAllConnections?.();
  await new Promise((resolve) => site.close(() => resolve(undefined)));
  await fs.rm(host.dataDir, { recursive: true, force: true });
}

/** @param {string} url @param {object} [extra] */
async function saved(url, extra = {}) {
  const text = await agent.done("import_link", { url, ...extra });
  const id = String(text.split("\n").at(1)).slice(host.baseUrl.length + 1);
  const hole = await host.storage.loadHole(id);
  assert.ok(hole, `${text} names a stored document`);
  return { id, text, hole, markdown: String(hole.nodes.at(0).markdown) };
}

/** @param {string} url @param {RegExp} reason */
async function notSaved(url, reason) {
  const count = (await host.storage.listHoles()).length;
  const answer = await agent.call("import_link", { url });
  assert.ok(answer.isError, `${url}: ${answer.text}`);
  assert.match(answer.text, /^没有存进画布。/);
  assert.match(answer.text, reason);
  assert.equal((await host.storage.listHoles()).length, count, `${url} saved nothing`);
}

async function verifyPage() {
  const page = await saved(`${SITE}/post?page=1`, { tags: ["缓存"] });
  assert.match(page.text, /^已整篇存进画布的「待学习」：《缓存一致性》，\d+ 字。\n.+\n原文开头：先删缓存。/);
  assert.match(page.markdown, /asset:web-image-001\.png/);
  assert.deepEqual(page.hole.nodes.at(0).extensions.tags, ["待学习", "缓存"]);

  const before = visits.length;
  const again = await saved(`${SITE}/post?utm_source=x&page=1#part`);
  assert.match(again.text, /^画布里已经有这篇/);
  assert.equal(again.id, page.id);
  assert.equal(visits.length, before, "a link already saved is not read again");

  const { title: current_title, version } = await agent.read("read_document", { document_id: page.id });
  await agent.done("delete_document", { document_id: page.id, current_title, version });
  const [one, other] = await Promise.all([saved(`${SITE}/post?page=1`), saved(`${SITE}/post?page=1`)]);
  assert.equal(one.id, other.id, "the same link twice at once is one document");
  assert.notEqual(one.id, page.id, "after deletion the link makes a new document");
  assert.equal((await agent.read("list_versions", { document_id: page.id })).items.length, 1, "the deleted one can still be restored");
  assert.deepEqual(asked, [], "an ordinary page needs no other service");
}

async function verifyRelay() {
  for (const name of ["refused", "shell", "paper.pdf"]) {
    const page = await saved(`${SITE}/${name}`);
    assert.equal(page.hole.title, "代读的标题");
    assert.equal(asked.at(-1), `${["https:", "r.jina.ai"].join("//")}/${SITE}/${name}`);
    assert.equal(page.hole.nodes.at(0).base_url, `${SITE}/${name}`, "the source stays the original link");
  }
  await notSaved(`${SITE}/checked`, /没有读到正文。代读没有拿到正文。/);

  const before = asked.length;
  for (const name of ["private", "paid", "members", "missing"]) await notSaved(`${SITE}/${name}`, /登录|错误|不存在/);
  await notSaved("not a link", /不是有效的网页链接/);
  await notSaved(SITE.replace("//", "//user:pass@"), /只支持公开的网页链接/);
  assert.equal(asked.length, before, "pages for members and missing pages never go to Jina");
}

async function verifyPosts() {
  const thread = await saved(`${X}/amy/status/123?s=20`);
  assert.equal(thread.hole.title, "艾米：第一条");
  assert.equal(thread.markdown, "作者：艾米（@amy） · 2026-11-06\n\n第一条  \n第二行\n\n![配图](asset:web-image-001.png)\n\n---\n\n第二条\n\n> 引用 @cat：  \n> 被引用\n\n---\n\n第三条");
  assert.equal((await saved(`${X}/i/web/status/123`)).id, thread.id, "one post under any address");

  const article = await saved(`${X}/amy/article/200`);
  assert.equal(article.hole.title, "长文标题");
  assert.match(article.markdown, /长文正文[\s\S]*不含图片和视频/, "text without its images says so");
  await notSaved(`${X}/amy/status/201`, /只读到一部分/);
  await notSaved(`${X}/amy/status/202`, /没有读到文字/);
  await notSaved(`${X}/amy/status/300`, /./);
}

async function verifyArticle() {
  const before = asked.length;
  const { hole, markdown } = await saved(`${X}/amy/status/210`);
  assert.equal(hole.title, "花园日记");
  assert.ok(asked.slice(before).every((url) => new URL(url).hostname === "api.fxtwitter.com"));
  assert.doesNotMatch(markdown, /i\/article|javascript:/);
  assert.match(markdown, /asset:web-image-001.png[\s\S]+早春[\s\S]+asset:web-image-002.png/);
  assert.match(markdown, /补充说明[\s\S]+更多花草[\s\S]+完结/);
  assert.equal(markdown.match(/原帖/g)?.length, 3);
  assert.match(markdown, /视频，请到原帖观看/);
  const body = JSDOM.fragment(renderMarkdownToHtml(markdown));
  assert.equal(body.querySelector("h2")?.textContent, "早春");
  assert.match(body.textContent || "", /前文“引号。”后文/);
  assert.equal(body.querySelector("strong")?.textContent, "引号");
  assert.equal(body.querySelector("a strong")?.textContent, "乙丙");
  assert.equal(body.querySelector("a")?.textContent, "乙丙丁");
  assert.equal(Array.from(body.querySelectorAll("a em"), (em) => em.textContent).join(""), "乙丙丁");
  assert.equal(body.querySelector("strong + em")?.textContent, "冬瓜");
  assert.equal(body.querySelector("strong + em")?.previousElementSibling?.textContent, "南瓜");
  const links = body.querySelectorAll("a");
  assert.equal(links[1]?.textContent, "[甲] (乙)");
  assert.equal(links[1]?.getAttribute("href"), `${SITE}/a%20%5Bb%5D%28c%29`);
  assert.match(links[2]?.getAttribute("href") || "", /status\/789$/);
  assert.ok(body.textContent?.includes(literal));
  assert.ok(body.textContent?.includes("嵌入内容"));
  assert.ok(body.querySelector("p br"));
  assert.equal(body.querySelectorAll("ul > li").length, 2);
  assert.equal(body.querySelector("pre code")?.textContent, "a\n  b\n```");
  await notSaved(`${X}/amy/status/213`, /./);
}

async function verifyArticleSyntax() {
  const url = `${SITE}/foo_bar_baz?a=1`;
  const stars = `${SITE}/a*b*c`;
  const note = "脚注[31] [^1] foo_bar_baz $5";
  const ordered = (/** @type {string} */ text, depth = 0) => ({ type: "ordered-list-item", text, depth });
  const content = {
    blocks: [
      { text: `见 ${url}，看${stars}后文。` },
      { text: `见${stars}。`, inlineStyleRanges: [{ offset: 1, length: stars.length, style: "Bold" }] },
      { text: stars, entityRanges: [{ offset: 0, length: stars.length, key: 0 }] },
      { type: "header-two", text: "1. 记事" },
      { text: note }, { text: "[a](b)", inlineStyleRanges: [{ offset: 1, length: 1, style: "Bold" }] },
      { text: "[^1]: 注释" }, { text: "[外]", entityRanges: [{ offset: 1, length: 2, key: 0 }] },
      atomic(1), atomic(2), { text: "围栏之后" },
      ...Array.from({ length: 10 }, (_, i) => ordered(`花${i + 1}`)),
      ordered("白", 1), ordered("红", 1), ordered("草"), ordered("绿", 1), { text: "分隔" }, ordered("[x] 重来"),
    ],
    entityMap: [
      { key: "0", value: { type: "LINK", data: { url } } },
      { key: "1", value: { type: "MARKDOWN", data: { markdown: "```js\nlet a = 1;\n```" } } },
      { key: "2", value: { type: "MARKDOWN", data: { markdown: "~~~\n未结束" } } },
    ],
  };
  const status = post("214", "", { article: { title: "排版", content } });
  const reader = createLinkReader({ upstreamFetch: async () => Response.json({ status }) });
  const { text } = await reader.readPost("214", AbortSignal.timeout(5000));
  const body = JSDOM.fragment(renderMarkdownToHtml(text));
  const links = Array.from(body.querySelectorAll("a"));
  assert.deepEqual(links.map((a) => a.getAttribute("href")), [url, stars, stars, url, url]);
  assert.deepEqual(links.map((a) => a.textContent), [url, stars, stars, stars, "外]"]);
  assert.equal(body.querySelector("strong")?.textContent, stars);
  assert.ok(text.includes("## 1. 记事") && body.querySelector("h2")?.textContent === "1. 记事");
  assert.ok(text.includes(note) && body.textContent?.includes(note));
  assert.ok(body.textContent?.includes("[a](b)") && body.textContent.includes("[^1]: 注释"));
  assert.equal(body.querySelector("code.language-js")?.textContent, "let a = 1;");
  assert.equal(body.querySelector("pre + p")?.textContent, "围栏之后");
  assert.ok(text.includes("9. 花9\n10. 花10\n    1. 白\n    2. 红\n11. 草\n    1. 绿"));
  assert.ok(text.includes("分隔\n\n1. &#91;x&#93; 重来"));
  assert.equal(body.querySelectorAll("ol ol li").length, 3);
  assert.equal(body.querySelector("p + ol:last-child li")?.textContent, "[x] 重来");
}

async function verifyReaderAlone() {
  for (const [address, id] of [["/amy/status/1", "1"], ["/i/web/status/9", "9"], ["/amy/article/7", "7"], ["/i/article/7", ""], ["/amy", ""]]) {
    assert.equal(postId(new URL(String(address), X)), id);
  }
  assert.equal(postId(new URL("/amy/status/1", SITE)), "");

  const signal = AbortSignal.timeout(20_000);
  const reader = createLinkReader({ upstreamFetch });
  for (const id of ["200", "213", "300", "404"]) await assert.rejects(reader.readPost(id, signal), /没有读到帖子全文/, "without xread a preview or a cut thread is not whole");

  let reads = 0;
  const endless = createLinkReader({ upstreamFetch: async () => Response.json({ status: first, thread: [first, post(String(1000 + (reads += 1)), "还有")] }) });
  await assert.rejects(endless.readPost("123", signal), /没有读到帖子全文/);
  assert.equal(reads, 8);

  for (const [title, warning] of [["标题", "\nWarning: Target URL returned error 404: Not Found\n"], ["登录 - 某网站", ""], ["安全验证", ""]]) {
    const bad = createLinkReader({ upstreamFetch: async () => new Response(jina(String(title), warning), { headers: { "Content-Type": "text/plain" } }) });
    await assert.rejects(bad.readViaJina(SITE, signal), /代读没有拿到正文/);
  }
}

/** @param {number} timeoutMs @param {boolean} [stallRead] */
function testImporter(timeoutMs, stallRead = false) {
  /** @type {string[]} */
  const logs = [];
  /** @type {Promise<void>} */
  let deadline;
  /** @type {ReturnType<typeof import("../../src/server/source-article.js").createSourceReader>} */
  const readSource = async ({ url }, signal) => {
    assert.ok(signal);
    deadline = new Promise((resolve) => {
      if (signal.aborted) resolve();
      else signal.addEventListener("abort", () => resolve(), { once: true });
    });
    if (stallRead) {
      await deadline;
      throw new Error("aborted");
    }
    return { title: "Article", markdown: LONG, baseUrl: url.href, ingestId: "" };
  };
  const storage = { ...host.storage };
  const agentApi = createAgentApi({ storage, queueHole: (_, task) => task(), nextRevision: () => assert.fail() });
  const importLink = createLinkImporter({
    agentApi, readSource, links: createLinkReader({ upstreamFetch }), timeoutMs,
    log: (message) => logs.push(message),
  });
  return { storage, logs, waitForDeadline: () => deadline, run: (/** @type {string} */ url) => importLink({ url }, new AbortController().signal) };
}

async function verifyDeadline() {
  const count = (await host.storage.listHoles()).length;
  const { run } = testImporter(200, true);
  const from = performance.now();
  await assert.rejects(run(`${SITE}/slow`), (error) => error instanceof LinkReadError && /读取时间太长/.test(error.message));
  assert.ok(performance.now() - from < 3000);
  assert.equal((await host.storage.listHoles()).length, count);
}

/** @param {boolean} late */
async function verifyRecordingFailure(late) {
  const count = (await host.storage.listHoles()).length;
  const { storage, logs, waitForDeadline, run } = testImporter(late ? 200 : 30_000);
  storage.writeAgentTopics = async () => {
    if (late) await waitForDeadline();
    throw new Error("recording failed");
  };
  const url = `${SITE}/record-${late}`;
  const result = await run(url);
  assert.equal(result.duplicate, false);
  assert.ok(await storage.loadHole(result.document_id));
  assert.match(logs.join("\n"), /recording failed/);
  storage.writeAgentTopics = host.storage.writeAgentTopics;
  const again = await run(url);
  assert.equal(again.document_id, result.document_id);
  assert.equal(again.duplicate, true);
  assert.equal((await storage.listHoles()).length, count + 1);
}

async function verifyUncertainSave() {
  const { storage, waitForDeadline, run } = testImporter(200);
  const failure = new Error("save failed after write");
  const { saveHole } = host.storage;
  storage.saveHole = async (hole, options) => {
    await saveHole(hole, options);
    await waitForDeadline();
    throw failure;
  };
  await assert.rejects(run(`${SITE}/uncertain`), (error) => error === failure);

  host.storage.saveHole = async (hole, options) => {
    await saveHole(hole, options);
    throw failure;
  };
  try {
    const answer = await agent.call("import_link", { url: `${SITE}/post?page=1#!uncertain` });
    assert.ok(answer.isError);
    assert.match(answer.text, /没能确认有没有改动/);
    assert.doesNotMatch(answer.text, /save failed/);
  } finally {
    host.storage.saveHole = saveHole;
  }
}

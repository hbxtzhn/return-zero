import { renderMarkdownToHtml } from "../../src/core/markdown.js";
import { waitForTestHook } from "./wait-for-test-hook.mjs";
import { createPortableProjection } from "../../src/core/portable-projection.js";
import { CURRENT_SCHEMA_VERSION } from "../../src/core/schema.js";

/*
 * Small, deterministic libraries of documents for the knowledge-graph,
 * global-search, tag, card-link, and body-edit journeys. Each document is a
 * real schema-current hole wrapped as a .rabbithole file, so a test brings it
 * in through the product's own Open file path.
 */

/** Rendered text, as the browser's textContent of the card's .doc-content reads it. @param {string} markdown */
export function renderedText(markdown) {
  return renderMarkdownToHtml(markdown)
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;/g, "'").replace(/&amp;/g, "&");
}

let serial = 0;
function idFor(prefix) {
  serial += 1;
  return `${prefix}${String(serial).padStart(4, "0")}`;
}

/**
 * @param {{ title: string, markdown: string, tags?: string[], branches?: Array<{ quote?: string, occurrence?: number, question?: string, title: string, markdown: string, note?: boolean, children?: any[] }> }} spec
 */
export function buildHole(spec) {
  const rootId = idFor("root");
  const nodes = [];
  const now = "2026-01-01T00:00:00.000Z";
  nodes.push(node({
    id: rootId, parent_id: null, title: spec.title, markdown: spec.markdown, origin: null,
    position: { x: 0, y: 0 }, size: { w: 520, h: 420 },
    extensions: spec.tags?.length ? { tags: spec.tags } : {},
  }));
  let column = 0;
  /** @param {any} branch @param {string} parentId @param {string} parentMarkdown @param {number} depth */
  function add(branch, parentId, parentMarkdown, depth) {
    const id = idFor("node");
    let anchor = null;
    if (branch.quote) {
      const text = renderedText(parentMarkdown);
      let at = text.indexOf(branch.quote);
      for (let n = 1; n < (branch.occurrence || 1) && at !== -1; n++) at = text.indexOf(branch.quote, at + 1);
      if (at === -1) throw new Error(`Fixture quote not found: ${branch.quote}`);
      anchor = { offset_start: at, offset_end: at + branch.quote.length };
    }
    const origin = branch.note
      ? { kind: "note", ...(anchor ? { selected_text: branch.quote, anchor, branch_type: "selection" } : {}) }
      : { selected_text: branch.quote || "", question: branch.question || "", lens: null, anchor, branch_type: anchor ? "selection" : "followup" };
    nodes.push(node({
      id, parent_id: parentId, title: branch.title, markdown: branch.markdown, origin,
      position: { x: 600 + depth * 480, y: column++ * 360 }, size: { w: 420, h: 300 },
      extensions: {},
    }));
    for (const child of branch.children || []) add(child, id, branch.markdown, depth + 1);
  }
  for (const branch of spec.branches || []) add(branch, rootId, spec.markdown, 0);
  return {
    schema_version: CURRENT_SCHEMA_VERSION,
    hole_id: (0xa0000000 + (serial += 1)).toString(16),
    title: spec.title,
    root_id: rootId,
    created_at: now,
    updated_at: now,
    view_state: null,
    nodes,
  };

  /** @param {any} fields */
  function node(fields) {
    return {
      base_url: null, base_url_source: null, font_scale: 1, collapsed: false, status: "answered", read: true,
      created_at: now, ...fields,
    };
  }
}

/** @param {any} hole */
export function portableFile(hole) {
  return {
    name: `${hole.title.replace(/[^\w一-鿿]+/g, "-")}.rabbithole`,
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(createPortableProjection(hole, {}))),
  };
}

/** Bring documents in through the product's own file input, one at a time. @param {import("playwright").Page} page @param {any[]} holes */
export async function importHoles(page, holes) {
  await waitForTestHook(page, "currentHoleId");
  for (const hole of holes) {
    const before = await page.evaluate(() => window.__rabbitholeTest?.currentHoleId?.() || "");
    await page.setInputFiles("#file-md", portableFile(hole));
    await page.waitForFunction((previous) => {
      const id = window.__rabbitholeTest?.currentHoleId?.();
      return !!id && id !== previous;
    }, before);
    await page.waitForSelector(".card.root .doc-content[data-node-id]");
  }
}

/** A library shaped like the approved mock: hubs, shared tags, an untagged stray. */
export function sampleLibrary() {
  const p = (text) => text;
  return [
    buildHole({
      title: "QUIC 连接建立", tags: ["网络协议"],
      markdown: p("# QUIC 连接建立\n\nQUIC 把传输握手和加密握手合成一次往返。客户端的第一个 Initial 包里就带着 TLS ClientHello。\n\n恢复连接可以做到 0-RTT，但 0-RTT 数据可能被重放。"),
      branches: [
        { quote: "0-RTT 数据可能被重放", question: "为什么？", title: "0-RTT 为什么有重放风险", markdown: "因为服务端无法区分重发的首包。\n\n所以只允许幂等请求。",
          children: [{ quote: "幂等请求", question: "举例", title: "幂等请求举例", markdown: "GET 与 HEAD。" }] },
        { quote: "一次往返", question: "对比 TCP", title: "比 TCP+TLS 少几次往返", markdown: "TCP+TLS 1.3 首连需要两次往返。" },
        { quote: "Initial 包", title: "Initial 包里有什么", markdown: "加密的 ClientHello。", note: true },
      ],
    }),
    buildHole({
      title: "TLS 1.3 握手", tags: ["密码学", "网络协议"],
      markdown: "# TLS 1.3 握手\n\nTLS 1.3 把握手压到一次往返，密钥交换只保留 ECDHE。",
      branches: [
        { quote: "ECDHE", question: "是什么", title: "ECDHE 是什么", markdown: "椭圆曲线上的临时 Diffie-Hellman。" },
        { quote: "一次往返", question: "怎么做到", title: "1-RTT 怎么做到", markdown: "客户端先猜密钥共享。" },
      ],
    }),
    buildHole({
      title: "椭圆曲线入门", tags: ["密码学"],
      markdown: "# 椭圆曲线入门\n\n曲线上的点加法构成一个群。标量乘法很容易，反过来求离散对数很难。",
      branches: [
        { quote: "点加法", question: "几何意义", title: "点加法的几何意义", markdown: "连线与曲线的第三个交点再取对称。" },
        { quote: "离散对数", question: "为何难", title: "离散对数为何难", markdown: "目前没有亚指数算法。" },
      ],
    }),
    buildHole({
      title: "Raft 论文精读", tags: ["分布式", "数据库"],
      markdown: "# Raft 论文精读\n\nRaft 把共识拆成领导者选举、日志复制和安全性三部分。",
      branches: [
        { quote: "领导者选举", question: "怎么选", title: "领导者选举", markdown: "随机超时后发起投票。",
          children: [{ quote: "随机超时", question: "为何随机", title: "为什么要随机超时", markdown: "避免同时竞选导致分票。" }] },
        { quote: "日志复制", question: "流程", title: "日志复制流程", markdown: "领导者追加后并行发送 AppendEntries。" },
      ],
    }),
    buildHole({
      title: "B+ 树与 LSM 树", tags: ["数据库"],
      markdown: "# B+ 树与 LSM 树\n\nB+ 树就地更新，读快；LSM 树顺序写入，写快。",
      branches: [
        { quote: "顺序写入", question: "为什么快", title: "顺序写为什么快", markdown: "磁盘与 SSD 都偏爱顺序写。" },
      ],
    }),
    buildHole({
      title: "SICP 读书笔记",
      markdown: "# SICP 读书笔记\n\n程序是写给人读的，只是顺带能在机器上运行。",
      branches: [
        { quote: "写给人读的", question: "出处", title: "这句话的出处", markdown: "SICP 第一版前言。" },
      ],
    }),
  ];
}

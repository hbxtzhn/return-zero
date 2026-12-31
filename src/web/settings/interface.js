import { outputLanguage, subscribeSettings } from "./settings.js";
import { messages } from "./messages.js";
import { hostMessages } from "./host-messages.js";

// Live and frozen canvases share markup. Bind only web chrome and never rewrite
// the document, form values, search snippets, model names or graph titles.
const labels = [
  ":is(#settings-sheet,.settings-sheet-section) :is(h2,h3,label,button,small,strong,summary,option,p,a,output,.settings-sheet-label,.settings-label,.settings-sheet-sub,.settings-pane-title,.settings-info-tooltip,.provider-chip,.settings-recovery,.key-status,.server-settings-value,.model-group-label,.model-chip,.asking-ghost,.asking-removed-label,[data-settings-host],[role=status],.reading-sample p)",
  "#pal-ask,#taskbar button,#blank-start button,#blank-start-status,#composer-title,#composer-hint,#composer-hint span,#composer-modal button,#ingest-status,.rail-empty",
  ".provider-retry,.nc-handle,.combobox-surface .model-note,.field > span:first-child,.asking-surface h4,.rh-pdf-toolbar button span,.rh-pdf-toolbar-message,.combobox-retry,.model-group-label,.model-chip",
  ".sm-label,.restore-label,.cm-size-label,.note-pop-btn,.ask-commit-label,.ask-preset,#ask-implementation,#ask-reuse,.related-count,.tag-pop-label,.body-edit-actions button",
  ".graph-link-modes button,.graph-link-detail span,.related-header strong,.related-reason,.related-status,.related-action,.pal-empty,.pal-group,.pal-writing",
  "[data-notice-message],[data-notice-action],[data-notice-title],.provider-error-title,.provider-error-msg,.loading-status span,.rc-label,.rc-more",
  "#unlock-title,.unlock-copy,.unlock-status,.unlock-foot button,.unlock-card label,.capture-card label,#capture-title,.capture-result-label,.capture-home span,.card-note > .card-head > .card-title:not([contenteditable=true])",
].join(",");
const controls = "button,input,textarea,.rh-pdf-toolbar,.hl[aria-label],[role=dialog],[role=group],[role=listbox],[role=menu],.card-head,.card-badge,.card-handle,.card-resize,.note-editor,.graph-plate-group,#graph,svg[aria-label],#reader-main,#tb-document,#pinned-windows,#web-rail";
const isDefaultNoteTitle = el => el.matches(".card-note > .card-head > .card-title:not([contenteditable=true])") && /^(Note|笔记)$/.test(el.textContent?.trim() || "");
const canTranslate = el => el.matches(".hl[aria-label],.code-copy,.provider-error > :is(.provider-retry,.provider-error-title,.provider-error-msg)") || isDefaultNoteTitle(el);
const skip = "[data-custom-copy],.doc-content:not(.rh-pdf),.rh-pdf-scroll,.card-title,.note-pop-body,.pal-s,.pal-title,.pal-doc,.related-topic,.model-option,.tag-option,.tag-chip,[data-side],pre,code,[contenteditable=true]";
const keys = new Map();
for (const pair of [...messages, ...hostMessages]) for (const text of pair) keys.set(text, pair);

function translate(text, en) {
  const lookup = (s) => keys.get(s)?.[en ? 0 : 1] ?? s;
  if (keys.has(text)) return lookup(text);
  if (en) {
    const lost = /^已保存正文。(\d+) 个分支的原文已删除，标记已移除。$/.exec(text);
    if (lost) return `Body saved. Removed ${lost[1]} marks for deleted passages.`;
    if (text.startsWith("读取仓库失败。")) return "Repository read failed. " + translate(text.slice(7), true);
    if (text.startsWith("选择 ") && text.endsWith("。文件仅保存在此浏览器。")) return `Choose ${text.split("。")[0].slice(3).replace("，可同时选", ", optionally")}. Files stay in this browser.`;
    if (text.startsWith("正在阅读 ")) return "Reading " + text.slice(5);
    if (/^正在根据 \d+ 个文件/.test(text)) return `Generating an explanation from ${text.match(/\d+/)[0]} files…`;
    if (/^查看全部 \d+ 条$/.test(text)) return `Show all ${text.match(/\d+/)[0]}`;
    if (/^\d+ 条关联$/.test(text)) return text.split(" ")[0] + " links";
    if (text.startsWith("解除与") && text.endsWith("的关联")) return "Unlink " + text.slice(3, -3);
    if (text.startsWith("关联到")) return "Link to " + text.slice(3);
    if (text.startsWith("单独阅读 ")) return "Read " + text.slice(5) + " alone";
  } else {
    // Match the control prefix before generic Open/Show and sentence rules.
    // Everything after the prefix belongs to the author, including punctuation.
    if (text.startsWith("Open Note: ")) return "打开笔记：" + text.slice(11);
    if (text.startsWith("Open Answer: ")) return "打开回答：" + text.slice(13);
    if (text.startsWith("Read ") && text.endsWith(" alone")) return "单独阅读 " + text.slice(5, -6);
    if (text.startsWith("Show pinned window: ")) return "显示置顶卡片：" + text.slice(20);
    const endpoint = /^Couldn't reach (\S+)\. (Allow local network access|Check the URL)/.exec(text);
    if (endpoint) return `无法连接 ${endpoint[1]}，请检查${endpoint[2].startsWith("Allow") ? "本地网络权限" : "地址"}和接口跨域设置。`;
    if (/^Endpoint returned HTTP \d+\.$/.test(text)) return `接口返回 HTTP ${text.match(/\d+/)[0]}。`;
    if (/^Connected · \d+ models?$/.test(text)) return `已连接 · ${text.match(/\d+/)[0]} 个模型`;
    if (/^\d+ models?$/.test(text)) return text.split(" ")[0] + " 个模型";
    if (text.startsWith("Fetching URL via ")) return "正在读取链接…";
    if (text.startsWith("Copied “") && text.endsWith("” as Markdown")) return `已将「${text.slice(8, -13)}」复制为 Markdown`;
    if (text.startsWith('Deleted "')) return `已删除「${text.slice(9, -1)}」`;
    if (text.includes(". ")) return text.split(/(?<=\.) /).map(lookup).join(" ");
  }
  for (const [a, b] of [["Delete ", "删除 "], ["Open branch: ", "打开分支 "], ["Updated ", "更新于 "], ["Show ", "显示 "], ["Close ", "关闭 "], ["Open ", "打开 "], ["Remove tag ", "移除标签 "], ["Add tag ", "添加标签 "], ["Back to ", "返回 "], ["Pinned: ", "已置顶 "], ["Note: ", "笔记 "]]) {
    if (text.startsWith(en ? b : a)) return (en ? a : b) + text.slice((en ? b : a).length);
  }
  if (text.startsWith("→ ") && text.endsWith(" →")) return `→ ${lookup(text.slice(2, -2))} →`;
  if (text.includes(" · ")) return text.split(" · ").map(lookup).join(" · ");
  return text;
}

export function commandLabel(name) {
  return translate(name, outputLanguage() === "en");
}

let activeLocalizer = null;

/** Synchronously localize a detached or mounted DOM subtree using the active language. @param {ParentNode | null} root */
export function localizeSubtree(root) {
  if (!root || !activeLocalizer) return;
  activeLocalizer(root);
}

export function initInterface(onChange) {
  let language = outputLanguage();
  const attrs = ["aria-label", "title", "placeholder"];
  const selector = `${labels},${controls},button[aria-haspopup=listbox] > span`;
  // Remember the authored string so switching back never parses translated
  // output. Nodes are weakly held and can be recycled by the palette.
  const originals = new WeakMap();
  function render(node, key, value, set) {
    if (!value?.trim()) return;
    const state = originals.get(node) || {};
    const source = state[key]?.result === value ? state[key].source : value;
    const result = source.replace(/\S[\s\S]*\S|\S/, (s) => translate(s, language === "en"));
    if (result !== value) {
      state[key] = { source, result };
      originals.set(node, state);
      set(result);
    }
  }
  function update(el) {
    if (el.closest(skip) && !canTranslate(el)) return;
    if (el.matches(".reading-sample h2")) el.parentElement.lang = document.documentElement.lang;
    if (el.matches(controls)) for (const key of attrs) {
      if (key === "aria-label" && el.matches(".rail-open")) continue;
      render(el, key, el.getAttribute(key), (s) => el.setAttribute(key, s));
    }
    const placeholder = el.matches("button[aria-haspopup=listbox] > span") && /^(Checking…|Choose a model|Unavailable|检查中…|选择模型|不可用)$/.test(el.textContent);
    if (placeholder || el.matches(labels)) for (const node of el.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) render(node, "text", node.data, (s) => { node.data = s; });
    }
  }
  function visit(root) {
    if (!root) return;
    if (root.isConnected && root.closest?.(skip) && !canTranslate(root)) {
      if (root.matches?.(".doc-content,.provider-error")) root.querySelectorAll(".code-copy,.provider-error > *").forEach(update);
      return;
    }
    if (root.matches?.(selector)) update(root);
    root.querySelectorAll?.(selector).forEach(update);
  }
  activeLocalizer = visit;
  const observer = new MutationObserver((records) => {
    const roots = new Set();
    for (const record of records) {
      if (record.type === "attributes") update(record.target);
      else for (const node of record.addedNodes) {
        if (node.nodeType === Node.ELEMENT_NODE) roots.add(node);
        else if (node.nodeType === Node.TEXT_NODE && node.parentElement) update(node.parentElement);
      }
    }
    roots.forEach(visit);
  });
  function apply() {
    document.documentElement.lang = language === "zh" ? "zh-CN" : "en";
    visit(document.body);
  }
  apply();
  observer.observe(document.body, { childList: true, subtree: true, attributeFilter: attrs });
  subscribeSettings((settings) => {
    const next = outputLanguage(settings);
    if (language === next) return;
    language = next;
    apply();
    onChange();
  });
}

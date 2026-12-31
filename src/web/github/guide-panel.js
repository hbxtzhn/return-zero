import { iconSvg } from "../../core/html/icons.js";
import { buttonMarkup, iconButtonMarkup } from "../../core/html/markup.js";
import { escapeHtml } from "../../core/utils.js";
import { openPaletteSection } from "../../ui/palette.js";
import { outputLanguage } from "../settings/settings.js";
import { encodedPath } from "./repository.js";

// The saved graph is data, including all model labels. Only local indexes are
// actions. No repository text is passed to a graph language or evaluated.
export function readingSteps(guide, en) {
  if (guide.lessons.length >= 2) return guide.lessons;
  return guide.order.map(file => ({ ref: guide.files[file].ref, label: guide.files[file].path }));
}

export function openGuide({ source, trigger, visit, saved, focus, read, onClose, view }) {
  const en = outputLanguage() === "en";
  const t = (zh, english) => en ? english : zh;
  const { guide, snippets, repo, commit } = source;
  const { files, directory, edges, lessons, order } = guide;
  if (!Array.isArray(files) || files.length > 8 || !Array.isArray(directory) || directory.length > 808 ||
      !directory.every(path => typeof path === "string" && !/(^|\/)\.{1,2}(\/|$)|[\x00-\x1f\\]/.test(path)) ||
      ![edges, lessons, order].every(items => Array.isArray(items) && items.length <= 64) ||
      !files.every(f => typeof f?.path === "string" && snippets[f.ref]) ||
      !edges.every(e => files[e?.from] && files[e?.to] && snippets[e?.ref]) ||
      !order.every(i => files[i]) ||
      !lessons.every(s => snippets[s?.ref])) throw new Error(t("导览数据不完整。", "Incomplete guide data."));
  const tabs = lessons.length > 1 ? [t("仓库结构", "Structure"), t("阅读路线", "Reading order")] : [];
  const button = (label, action, index, extra = {}) => buttonMarkup({ label, dataAttrs: { action, index }, ...extra });
  const ref = (i, label = snippets[i]?.title, extra = {}) => snippets[i] ? button(label, "open", i, { title: snippets[i].title, ...extra }) : "";
  const node = i => ref(files[i].ref, files[i].path);
  const section = document.createElement("section");
  section.tabIndex = -1;
  section.className = "related-panel repo-guide";
  section.setAttribute("data-custom-copy", "");
  const title = t("源码导览", "Source guide");
  section.innerHTML = `<header class="related-header"><strong>${title}</strong><span class="related-topic">${escapeHtml(repo)} · ${escapeHtml(commit.slice(0, 8))}</span>
    ${iconButtonMarkup({ ariaLabel: t("关闭导览", "Close guide"), svgIconHtml: iconSvg("close"), dataAttrs: { action: "close" } })}</header>
    ${tabs.length ? `<div class="related-types">${tabs.map((label, i) => button(label, "tab", i)).join("")}</div>` : ""}
    <div class="related-results"></div><div class="related-status" role="status"></div>`;
  const list = section.querySelector(".related-results"), status = section.querySelector(".related-status");
  const controller = new AbortController();
  const dialog = openPaletteSection(section, { label: title, trigger, onClose() { controller.abort(); onClose(); } });
  if (!dialog) return null;
  let { prefix = "", limit = 12, active = -1 } = view;
  let folders = [], busy = false;
  const folderOf = i => files[i].path.slice(0, files[i].path.lastIndexOf("/") + 1);
  const groups = [];
  for (const edge of edges) {
    const from = folderOf(edge.from), to = folderOf(edge.to);
    let group = groups.find(g => g.from === from && g.to === to);
    if (!group) { group = { from, to, links: [] }; groups.push(group); }
    group.links.push(edge);
  }
  function diagram() {
    const root = t("根目录", "Root");
    const evidence = e => `<div class="repo-edge">${node(e.from)}${ref(e.ref, (e.hint ? t("可能导入", "Possible import") : t("引用", "Imports")) + " →", { className: "repo-via" })}${node(e.to)}</div>`;
    return groups.map(({ from, to, links }, i) => {
      if (links.length === 1) return evidence(links[0]);
      const left = button(from || root, "from", i);
      const right = from === to ? button(t("目录内引用", "Internal links"), "links", i) : button(to || root, "to", i);
      const direction = from === to ? "↻" : "→";
      const toggle = button(`${links.length} ${direction}`, "links", i, { className: "repo-via", ariaExpanded: String(active === i),
        ariaLabel: t(`查看 ${links.length} 条依赖`, `View ${links.length} dependencies`) });
      return `<div class="repo-edge">${left}${toggle}${right}</div>` + (active === i ? `<div class="repo-detail">${links.map(evidence).join("")}</div>` : "");
    }).join("");
  }
  function structure() {
    const map = new Map(), leaves = [];
    directory.forEach((path, i) => {
      if (!path.startsWith(prefix)) return;
      const name = path.slice(prefix.length), slash = name.indexOf("/");
      if (slash < 0) leaves.push(i);
      else {
        const key = name.slice(0, slash + 1);
        map.set(key, (map.get(key) || 0) + 1);
      }
    });
    folders = [...map.keys()];
    const rows = folders.slice(0, limit).map((name, i) => button(`${name} · ${map.get(name)}`, "folder", i));
    for (const i of leaves.slice(0, limit - rows.length)) {
      const path = directory[i], file = files.find(f => f.path === path), name = path.slice(prefix.length);
      if (file) rows.push(ref(file.ref, `${name} · ${t("有片段", "Excerpts")}`));
      else if (saved.has(path)) rows.push(button(`${name} · ${t("已展开", "Saved")}`, "saved", i));
      else if (read) rows.push(button(name, "read", i, { title: t("读取同版本的文件开头", "Read the start of this file at this revision") }));
      else rows.push(`<a target="_blank" rel="noreferrer" href="https://github.com/${escapeHtml(repo)}/blob/${commit}/${encodedPath(path)}">${escapeHtml(name)} ↗</a>`);
    }
    if (folders.length + leaves.length > limit) rows.push(button(t("显示更多", "More"), "more", 0));
    const heading = t("已读文件的依赖", "Dependencies in read files");
    return `${!prefix && edges.length ? `<strong>${heading}</strong>${diagram()}` : ""}
      <div class="repo-heading">${prefix ? button("‹ " + prefix, "up", 0) : t("文件目录", "Files")}</div><div class="repo-tree">${rows.join("")}</div>`;
  }
  function reading() {
    const topics = readingSteps(guide, en);
    return topics.map((s, i) =>
      ref(s.ref, `${i + 1}. ${s.label} · ${snippets[s.ref].title}`, { className: "repo-lesson" })).join("");
  }
  function render(tab) {
    Object.assign(view, { tab, prefix, limit, active });
    for (const el of section.querySelectorAll(".related-types button")) el.setAttribute("aria-pressed", String(Number(el.getAttribute("data-index")) === tab));
    list.innerHTML = tab === 1 && tabs.length ? reading() : structure();
    list.scrollTop = 0;
  }
  section.addEventListener("click", async event => {
    const target = /** @type {Element} */ (event.target).closest("button");
    if (!target) return;
    const { action, index } = target.dataset, i = Number(index);
    if (action === "close") return dialog.close();
    if (busy) return;
    status.textContent = "";
    if (action === "tab") return render(i);
    view.scroll = list.scrollTop;
    if (action === "saved") {
      dialog.close("programmatic", { restoreFocus: false });
      return focus(saved.get(directory[i]));
    }
    if (action === "open" || action === "read") {
      busy = true;
      try {
        status.textContent = t("正在读取源码…", "Reading source…");
        const snippet = action === "open" ? snippets[i] : await read(directory[i], controller.signal);
        if (controller.signal.aborted) return;
        dialog.close("programmatic", { restoreFocus: false });
        visit(snippet);
      } catch (error) { status.textContent = error.message; }
      finally { busy = false; }
      return;
    }
    if (action === "links") active = active === i ? -1 : i;
    if (action === "from" || action === "to") prefix = groups[i][action];
    if (action === "folder") prefix += folders[i];
    if (action === "up") prefix = prefix.replace(/[^/]+\/$/, "");
    limit = action === "more" ? limit + 30 : 12;
    const previous = list.scrollTop;
    render(0);
    if (action === "more" || action === "links") list.scrollTop = previous;
  });
  render(view.tab === 1 && tabs.length ? 1 : 0);
  list.scrollTop = view.scroll || 0;
  return dialog;
}

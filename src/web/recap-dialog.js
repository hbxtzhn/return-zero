import { buttonMarkup } from "../core/html/markup.js";
import { flushPendingSaves } from "../ui/transport-status.js";
import { buildNodeAnsweredEvent } from "../core/hole-host.js";
import { BRANCH_SELECTION } from "../core/hole/ask.js";
import { DEFAULT_ROOT, placeChild } from "../core/layout.js";
import { randomId } from "../core/utils.js";
import { recapInput, recapPath } from "./recap.js";

export function openRecap({ host, id, trigger, signal, canWrite, publish, en, focus }) {
  const path = recapPath(host.state.nodes, id);
  if (path.length < 2 || signal.aborted || !canWrite() || document.querySelector(".study-recap")) return;
  const t = (zh, english) => en ? english : zh;
  const button = (key, label) => buttonMarkup({ label, dataAttrs: { recap: key } });
  const dialog = document.createElement("dialog");
  dialog.className = "study-recap";
  dialog.setAttribute("data-custom-copy", "");
  dialog.setAttribute("aria-labelledby", "recap-heading");
  dialog.innerHTML = `<header><strong id="recap-heading">${t("AI 总结分支", "Summarize branch with AI")}</strong>${button("cancel", t("关闭", "Close"))}</header>
    <section>
      <label>${t("从哪张卡片开始", "Start at")}<select></select></label>
      <p class="recap-scope"></p>
      <label>${t("我的理解（选填）", "My explanation (optional)")}<textarea rows="4" maxlength="3000"></textarea></label>
      <div class="study-actions">${button("draft", t("帮我整理", "Summarize"))}${button("check", t("检查我的理解", "Check my explanation"))}</div>
      <div role="status"></div>
      <div class="recap-result" hidden>
        <label>${t("笔记标题", "Note title")}<input maxlength="120"></label>
        <label>${t("笔记正文", "Note text")}<textarea rows="9" maxlength="24000"></textarea></label>
        <div class="study-actions">${button("save", publish ? t("另存并公开", "Save and publish") : t("另存为笔记", "Save as note"))}</div>
      </div>
    </section>`;
  const start = dialog.querySelector("select"), attempt = dialog.querySelector("textarea");
  const result = /** @type {HTMLElement} */ (dialog.querySelector(".recap-result"));
  const text = result.querySelector("textarea"), title = result.querySelector("input");
  const status = dialog.querySelector("[role=status]");
  const action = name => /** @type {HTMLButtonElement} */ (dialog.querySelector(`[data-recap="${name}"]`));
  const current = path.at(-1);
  for (const [i, card] of path.slice(0, -1).entries()) start.add(new Option(card.title || card.origin?.question || "…", String(i)));
  start.value = String(Math.max(0, path.length - 8));
  const selected = () => path.slice(Number(start.value));
  const unchanged = () => selected().every(card => {
    const live = host.state.nodes.get(card.id);
    return live?.status === "answered" && live.parent_id === card.parent_id && live.markdown === card.markdown && live.title === card.title;
  });
  let busy = false, saving = false, dirty = false;
  const controller = new AbortController();
  const live = () => !controller.signal.aborted && !signal.aborted && canWrite();
  function sync() {
    const count = selected().length;
    dialog.querySelector(".recap-scope").textContent = t(`到「${current.title}」共 ${count} 张卡片`, `Through “${current.title}” · ${count} cards`);
    start.disabled = attempt.disabled = busy;
    text.disabled = title.disabled = busy;
    action("cancel").disabled = saving;
    action("draft").disabled = busy;
    action("check").disabled = busy || !attempt.value.trim();
    action("save").disabled = busy || !title.value.trim() || !text.value.trim() || text.value.length > 24000;
  }
  function close() {
    controller.abort();
    signal.removeEventListener("abort", close);
    dialog.close();
    dialog.remove();
    if (!signal.aborted && trigger?.isConnected) trigger.focus({ preventScroll: true });
  }
  signal.addEventListener("abort", close, { once: true });
  const cancel = () => {
    if (!saving && (!(dirty || attempt.value.trim()) || window.confirm(t("放弃未保存的内容？", "Discard unsaved text?")))) close();
  };
  dialog.oncancel = event => { event.preventDefault(); cancel(); };
  dialog.onkeydown = event => event.stopPropagation();
  action("cancel").onclick = cancel;
  dialog.oninput = event => { if (result.contains(/** @type {Node} */ (event.target))) dirty = true; sync(); };
  start.onchange = sync;
  const stale = t("分支已变化，请重新打开。", "The branch changed. Reopen it.");
  async function generate(check) {
    if (busy || !live() || (check && !attempt.value.trim())) return;
    if (!host.provider?.requestText) { status.textContent = t("请先配置模型。", "Configure a model first."); return; }
    if (dirty && !window.confirm(t("用新结果替换已编辑的草稿？", "Replace your edited draft?"))) return;
    busy = true;
    sync();
    status.textContent = t("正在整理…", "Working…");
    try {
      await flushPendingSaves();
      await host.flushSave();
      if (!live()) return;
      if (!unchanged()) { status.textContent = stale; return; }
      const input = check ? attempt.value.trim() : "";
      const reply = (await host.provider.requestText(recapInput(selected(), input, en), controller.signal)).trim();
      if (!live()) return;
      if (!unchanged()) { status.textContent = stale; return; }
      if (!reply || reply.length > 20000) throw new Error("length");
      title.value = (t("整理 · ", "Recap · ") + current.title).slice(0, 120);
      text.value = input ? `## ${t("我的理解", "My explanation")}\n\n${input}\n\n## ${t("对照与补充", "Review")}\n\n${reply}` : reply;
      result.hidden = false;
      dirty = false;
      status.textContent = "";
      result.scrollIntoView({ block: "nearest" });
    } catch { if (live()) status.textContent = t("未能生成草稿，请检查模型或缩短范围。", "Could not generate a draft. Check the model or shorten the range."); }
    finally { busy = false; sync(); }
  }
  action("draft").onclick = () => generate(false);
  action("check").onclick = () => generate(true);
  action("save").onclick = async () => {
    if (busy || !live() || result.hidden || !text.value.trim() || !title.value.trim()) return;
    if (!unchanged()) { status.textContent = stale; return; }
    saving = busy = true;
    sync();
    try {
      await host.flushSave();
      if (!live()) return;
      if (!unchanged()) { status.textContent = stale; return; }
      const parent = host.state.nodes.get(id);
      const position = placeChild({ ...parent, size: parent.size || DEFAULT_ROOT }, BRANCH_SELECTION, {
        childrenOf: parentId => [...host.state.nodes.values()].filter(n => n.parent_id === parentId && !n.view?.docked),
      });
      const noteId = randomId("node");
      host.dispatch({ type: "node_create", id: noteId, parent_id: id, origin: { kind: "note" },
        position, title: title.value.trim(), markdown: text.value.trim() });
      await host.flushSave(() => host.dispatch({ type: "delete_node", node_id: noteId }));
      if (live()) host.emit(buildNodeAnsweredEvent(host.state.nodes.get(noteId)));
      if (!live()) return;
      close();
      focus(noteId);
    } catch { if (live()) status.textContent = t("保存失败，请检查权限或连接。", "Save failed. Check access or connection."); }
    finally { saving = busy = false; sync(); }
  };
  sync();
  document.body.append(dialog);
  dialog.showModal();
}

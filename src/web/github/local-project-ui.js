import { buttonMarkup } from "../../core/html/markup.js";
import { openDialog } from "../../ui/primitives/dialog.js";
import { ProviderError } from "../provider/errors.js";
import { forgetProject, linkProject, readProject, refreshProject, searchProject } from "./local-project.js";
import { projectQuery } from "./project-query.js";
import { numberedSources } from "./study.js";
import { outputLanguage } from "../settings/settings.js";
const t = (zh, en) => outputLanguage() === "en" ? en : zh;

export function previewSources(sources, { signal, visibility, followup = false }) {
  signal.throwIfAborted();
  const data = numberedSources(sources);
  const size = new TextEncoder().encode(data.map(item => item.lines).join("\n")).length;
  const overlay = document.createElement("div");
  overlay.className = "composer-modal project-preview" + (followup ? " project-followup" : "");
  const action = (label, choice, primary = false) => buttonMarkup({ bare: true, label, className: primary ? "web-primary" : "composer-ghost", dataAttrs: { choice } });
  overlay.innerHTML = `<section class="composer-card">
    <strong>${t("发给模型的源码", "Code to send")} · ${data.length} ${t("个文件", data.length === 1 ? "file" : "files")} · ${(size / 1024).toFixed(1)} KB</strong>
    <div class="unlock-copy"></div><div class="project-code" tabindex="0"></div>
    <div class="unlock-foot">${action(t("取消", "Cancel"), "cancel")}${followup ? action(t("仅用画布", "Canvas only"), "canvas") : ""}${action(t("确认发送", "Send code"), "send", true)}</div>
  </section>`;
  overlay.querySelector(".unlock-copy").textContent = visibility;
  const code = overlay.querySelector(".project-code");
  for (const item of data) {
    const title = document.createElement("strong");
    title.textContent = item.path + (sources[item.id - 1].partial ? t(" · 节选", " · Excerpt") : "");
    const text = document.createElement("pre");
    text.textContent = item.lines;
    code.append(title, text);
  }
  document.body.append(overlay);
  return new Promise(resolve => {
    let choice = "cancel";
    const abort = () => dialog.close("abort");
    const dialog = openDialog({ backdrop: overlay, dialog: overlay.firstElementChild, label: t("发给模型的源码", "Code to send"),
      trigger: document.activeElement, initialFocus: code, closeOnBackdrop: true,
      onClose() {
        signal.removeEventListener("abort", abort);
        overlay.remove();
        resolve(choice);
      } });
    signal.addEventListener("abort", abort, { once: true });
    for (const button of overlay.querySelectorAll("button[data-choice]")) button.addEventListener("click", () => {
      choice = button.getAttribute("data-choice");
      dialog.close("programmatic");
    });
  });
}

const readOnly = { mode: "read" };
const cancelled = () => new ProviderError(t("已取消发送。", "Sending canceled."), { code: "project_cancelled" });

export function bindLocalProject({ host, canEdit, visibility, notify }) {
  const id = host.holeId;
  const mounts = new Set();
  let record, permission;
  async function reload() {
    record = await readProject(id).catch(() => null);
    permission = await record?.root.queryPermission(readOnly).catch(() => "denied");
    for (const section of mounts) {
      if (!section.isConnected || !canEdit()) mounts.delete(section);
      else render(section);
    }
  }
  const ready = reload();
  function render(section) {
    const button = (label, action) => buttonMarkup({ label, dataAttrs: { project: action } });
    section.innerHTML = `<summary>${t("本地项目", "Local project")}</summary>${!record ? button(t("关联目录", "Link folder"), "link") :
      (permission !== "granted" ? button(t("重新授权", "Allow access"), "grant") : "") + button(t("断开目录", "Disconnect"), "disconnect")}`;
  }
  async function change(action) {
    if (!canEdit()) return;
    try {
      if (action === "link") {
        const root = await window["showDirectoryPicker"](readOnly);
        if (!canEdit()) return;
        await linkProject(id, root);
      } else if (action === "grant") {
        if (await record.root.requestPermission(readOnly) !== "granted") notify(t("未获得读取权限。", "Folder access denied."));
      } else if (action === "disconnect") {
        await forgetProject(id);
        notify(t("已断开目录。", "Folder disconnected."));
      }
    } catch (error) {
      if (error?.name !== "AbortError") notify(t("请重新关联目录。", "Link the folder again."));
    }
    await reload();
  }
  host.mountProject = container => {
    if (!canEdit() || container.querySelector(".project-link")) return;
    const section = document.createElement("details");
    section.className = "project-link";
    section.addEventListener("click", event => {
      const button = /** @type {Element} */ (event.target).closest("button[data-project]");
      if (button) void change(button.getAttribute("data-project"));
    });
    container.prepend(section);
    mounts.add(section);
    void ready.then(() => render(section));
  };
  host.projectSources = async (context, signal) => {
    const query = projectQuery(context);
    if (!query) return null;
    await ready;
    await reload();
    if (!record || !canEdit()) return null;
    if (permission !== "granted") {
      notify(t("目录权限已过期，本次仅用画布。", "Folder access expired. Using the canvas only."));
      return null;
    }
    const { root, index, version } = record;
    let result;
    try {
      result = await searchProject(root, index, query, signal);
    } catch (error) {
      if (signal.aborted) throw error;
      throw new ProviderError(t("读取失败，请重新关联目录。", "Could not read project. Link the folder again."), { code: "project_read" });
    }
    signal.throwIfAborted();
    if (!canEdit()) throw cancelled();
    const { sources } = result;
    if (!sources.length) {
      notify(t("未找到匹配源码，本次仅用画布。", "No matching code. Using the canvas only."));
      return [];
    }
    const choice = await previewSources(sources, { signal, visibility: visibility(), followup: true });
    if (choice === "cancel" || !canEdit()) throw cancelled();
    const current = await refreshProject(id, version, result.index).catch(() => null);
    if (current?.version !== version || !canEdit()) throw cancelled();
    return choice === "send" ? numberedSources(sources) : null;
  };
  return () => { mounts.clear(); host.projectSources = null; host.mountProject = null; };
}

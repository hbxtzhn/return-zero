import { buttonMarkup, iconButtonMarkup } from "../../core/html/markup.js";
import { iconSvg } from "../../core/html/icons.js";
import { openPaletteSection } from "../../ui/palette.js";
import { outputLanguage } from "../settings/settings.js";
import { answerMessages, comparisonPassages, parseAnswer, passages, savedAnswer, sourcePath } from "./answer.js";

export async function askLibrary({ question, trigger, comparison = null, canWrite, server = false, navigate, getProvider, searchIndex, save }) {
  const en = outputLanguage() === "en";
  const controller = new AbortController();
  const { signal } = controller;
  const section = document.createElement("section");
  section.tabIndex = -1;
  section.className = "related-panel library-answer";
  const label = comparison ? (en ? "Compare cards" : "对比学习") : (en ? "Ask library" : "问知识库");
  section.innerHTML = `<header class="related-header"><strong>${label}</strong><span class="related-topic"></span>
    ${iconButtonMarkup({ ariaLabel: en ? "Close" : "关闭", svgIconHtml: iconSvg("close"), dataAttrs: { close: true } })}</header>
    <div class="related-results"><div class="answer-body"></div><div class="answer-sources"></div></div>
    <div class="related-status" role="status"></div><div class="answer-actions" hidden>
    ${buttonMarkup({ label: server ? (en ? "Save and publish" : "保存并公开") : (en ? "Save as document" : "保存为文档"), dataAttrs: { save: true } })}</div>`;
  section.querySelector(".related-topic").textContent = question;
  const dialog = openPaletteSection(section, { label, trigger, onClose: () => controller.abort() });
  if (!dialog) return;
  section.querySelector("[data-close]").addEventListener("click", () => dialog.close());
  const status = section.querySelector("[role=status]");
  const body = section.querySelector(".answer-body");
  const list = section.querySelector(".answer-sources");
  const button = /** @type {HTMLButtonElement} */ (section.querySelector("[data-save]"));
  if (question.length > 1500) {
    status.textContent = en ? "Shorten your question to 1,500 characters." : "请将问题缩短到 1500 字以内。";
    return;
  }
  try {
    status.textContent = en ? "Finding passages…" : "正在查找相关段落…";
    const provider = await getProvider();
    if (!provider) {
      status.textContent = en ? "Configure a model before asking." : "请先配置可用的模型。";
      return;
    }
    signal.throwIfAborted();
    const index = await searchIndex();
    signal.throwIfAborted();
    const sources = comparison ? comparisonPassages(index, comparison) : passages(index, question);
    if (!sources.length) {
      status.textContent = en ? "No matching passages. Try a more specific term." : "没有找到相关段落，试试更具体的关键词。";
      return;
    }
    if (signal.aborted || !canWrite()) return;
    status.textContent = en ? `Reading ${sources.length} passages…` : `正在阅读 ${sources.length} 条相关段落…`;
    const messages = answerMessages(question, sources, en, !!comparison);
    const text = await provider.requestText(messages, signal);
    if (signal.aborted || !canWrite()) return;
    const answer = parseAnswer(text, sources);
    function reference(number, details = false) {
      const source = sources[number - 1];
      const link = document.createElement("a");
      link.href = sourcePath(source);
      link.textContent = details ? `[${number}] ${source.title}` : `[${number}]`;
      link.title = source.title;
      if (details) {
        const sample = document.createElement("small");
        sample.textContent = (source.anchor?.passage || source.passage).slice(0, 140);
        link.append(sample);
      }
      link.addEventListener("click", (event) => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        dialog.close("programmatic", { restoreFocus: false });
        void navigate(source.holeId, source.nodeId, { passage: source.passage.slice(0, 160), ...source.anchor });
      });
      return link;
    }
    for (const part of answer.parts) body.append(part.number ? reference(part.number) : part.text);
    const indices = answer.cited.length ? answer.cited : sources.map((_, i) => i + 1);
    for (const number of indices) list.append(reference(number, true));
    status.textContent = "";
    button.parentElement.hidden = false;
    button.onclick = async () => {
      if (!canWrite() || button.disabled || signal.aborted) return;
      button.disabled = true;
      try {
        const { markdown, links } = savedAnswer(answer, sources, en);
        await save(question.slice(0, 160), markdown, links, signal);
        dialog.close();
      } catch {
        button.disabled = false;
        status.textContent = en ? "Could not save the answer." : "保存失败，请检查连接和存储状态。";
      }
    };
  } catch (error) {
    if (signal.aborted) return;
    status.textContent = error.status === 429 ? (en ? "Model limit reached. Try again later." : "模型调用受限或今日额度已用完，请稍后再试。")
      : (en ? "Unable to answer. Check the model and try again." : "无法生成回答，请检查模型配置后重试。");
  }
}

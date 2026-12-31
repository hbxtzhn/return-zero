import { isNoteNode } from "../core/hole/ask.js";
import { buttonMarkup } from "../core/html/markup.js";
import { sendFollowup } from "../ui/ask-followups.js";
import { childrenOf, nodes, sessionPhase, setCurrentNodeId, viewOnly } from "../ui/core.js";
import { readerScroller } from "../ui/reader.js";
import { revealPassage } from "./related/panel.js";
import { resolveReference } from "./transport/study-references.js";
import { recapPath } from "./recap.js";
import { mountReadingBlocks } from "./reading-blocks.js";
import { decorateReading } from "./reading-outline.js";
import { learningCss, readingCss } from "../ui/hosts/live/reading-style.js";
import { readingContinuity } from "./reading-continuity.js";
import { createTrail } from "./learning-trail.js";
import { questionKey, questionsOf } from "./provider/exploration.js";
import { mountFooter } from "./settings/footer.js";
import { outputLanguage } from "./settings/settings.js";

function followup(id, question) {
  const key = questionKey(question);
  return childrenOf(id).find(n => !isNoteNode(n) && !n.origin?.selected_text && questionKey(n.origin?.question) === key);
}

// Use the same match for display and activation. A pending or failed branch
// can be reopened without another request, but isn't an answered question.
function renderQuestions(group, node, questions) {
  const en = outputLanguage() === "en";
  if (!group.firstChild) {
    group.innerHTML = `<details><summary>${en ? "Explore next" : "继续探索"}</summary>` + questions.map((label, i) =>
      buttonMarkup({ label, dataAttrs: { question: i } })).join("") + "</details>";
  }
  // Keep keyboard focus when a different answer finishes streaming.
  for (const button of group.querySelectorAll("button")) {
    const existing = followup(node.id, questions[Number(button.dataset.question)]);
    const title = existing ? (en ? "Open existing branch" : "打开已有分支") : "";
    if (button.title !== title) button.title = title;
    if (existing?.status !== "answered") button.lastElementChild?.remove();
    else if (!button.lastElementChild) {
      const status = document.createElement("span");
      status.className = "learn-answered";
      status.textContent = en ? "Answered" : "已有回答";
      button.append(status);
    }
  }
}

function mountReferences(host, node, container, reader, trail, en) {
  const refs = node.extensions?.study?.references;
  if (!Array.isArray(refs?.links)) return;
  const links = refs.links.slice(0, 5).filter(link => link && typeof link === "object" && (!link.id || typeof link.id === "string"));
  if (!links.length) return;
  const group = document.createElement("div");
  group.className = "study-sources";
  group.setAttribute("data-custom-copy", "");
  if (links.length) {
    group.append(document.createTextNode(en ? " Reference excerpts" : " 参考片段"));
    group.insertAdjacentHTML("beforeend", links.map((link, index) => {
      const label = link.id ? (host.state.nodes.get(link.id)?.title || (en ? "Earlier answer" : "已有讲解"))
        : link.page ? `PDF p. ${link.page}` : link.section || (en ? "Original" : "原文");
      return buttonMarkup({ label: String(label).slice(0, 120), title: String(label).slice(0, 180), dataAttrs: { reference: index } });
    }).join(""));
  }
  group.onclick = async event => {
    const button = /** @type {Element} */ (event.target).closest("button");
    if (!button || !group.isConnected) return;
    const target = resolveReference(host.state, links[Number(button.dataset.reference)]);
    if (!target || !nodes[target.id] || nodes[target.id]._pendingDelete || target.id === node.id) {
      host.onToast?.({ message: en ? "This passage changed or is no longer available." : "片段已变更或已移除。" });
      return;
    }
    const other = nodes[target.id];
    await trail.visit(node, other, reader);
    if (host.disposed || nodes[target.id] !== other) return;
    const body = reader ? readerScroller(target.id) : other.bodyEl;
    if (!body || !await revealPassage(target.id, target, body)) {
      host.onToast?.({ message: en ? "Opened the card. No unique text match." : "已打开卡片，未能唯一定位原句。" });
    }
  };
  container.append(group);
}

// Keep all generated controls outside .doc-content so selections, notes,
// Markdown exports and the next prompt use only the author's prose.
export function createLearning(canAsk, sourceHost, related, options) {
  const trail = createTrail();
  const life = new AbortController();
  const style = document.createElement("style");
  style.id = "learning-styles";
  style.textContent = learningCss + "\n" + readingCss;
  document.head.append(style);
  life.signal.addEventListener("abort", () => style.remove(), {once:true});
  const mount = (node, container, reader) => {
    if (isNoteNode(node)) return;
    decorateReading(node, container, reader, life.signal);
    mountReadingBlocks(node, container.querySelector(":scope > .doc-content"), life.signal);
    if (node.source) {
      trail.mount(node, container, reader, outputLanguage() === "en");
      return;
    }
    // Completing a child repaints its own card, but not its parent's body.
    const parent = nodes[node.parent_id];
    if (parent?.extensions?.study?.questions && !node.origin?.selected_text) {
      for (const surface of [parent.bodyEl, readerScroller(parent.id)]) {
        const group = surface?.querySelector('.learn-next[data-footer="next"]');
        if (group) renderQuestions(group, parent, questionsOf(parent.extensions.study.questions));
      }
    }
    if (node.status !== "answered") return;
    if (node.id === sourceHost.state?.root_id && !viewOnly) sourceHost.mountProject?.(container);
    if (node.extensions?.github?.path) sourceHost.mountSource?.(node.id, container);
    const en = outputLanguage() === "en";
    trail.mount(node, container, reader, en);
    mountReferences(sourceHost, node, container, reader, trail, en);
    if (!node.extensions?.github?.path && !container.querySelector(".study-sources")) related.suggest(node.id, container);
    const questions = questionsOf(node.extensions?.study?.questions);
    if (!questions.length || viewOnly || !canAsk()) return;
    const group = mountFooter(container, "next", (section, enabled) => {
      if (!enabled || !canAsk()) return;
      section.className = "learn-next";
      renderQuestions(section, node, questions);
    });
    group.addEventListener("click", event => {
      const button = /** @type {Element} */ (event.target).closest("button");
      if (!button || !canAsk() || sessionPhase() !== "live" || node.status !== "answered" || !container.isConnected) return;
      const question = questions[Number(button.dataset.question)];
      const existing = followup(node.id, question);
      if (existing) void trail.visit(node, existing, reader);
      else {
        const child = sendFollowup(node, question, null);
        if (child && !reader) setCurrentNodeId(child.id);
      }
    });
  };
  mount.returned = readingContinuity(life.signal);
  mount.canRecap = id => options.canWrite() && recapPath(sourceHost.state.nodes, id).length >= 2;
  mount.recap = async (id, trigger) => {
    if (!mount.canRecap(id)) return;
    try {
      const { openRecap } = await import("./recap-dialog.js");
      openRecap({ ...options, host: sourceHost, id, trigger, signal: life.signal, en: outputLanguage() === "en" });
    } catch { sourceHost.onToast?.({ message: outputLanguage() === "en" ? "Cannot open recap." : "无法打开分支整理。" }); }
  };
  mount.dispose = () => life.abort();
  return mount;
}

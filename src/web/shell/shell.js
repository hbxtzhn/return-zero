import { CANVAS_SHELL } from "../../core/html/shell.js";
import { buttonMarkup, iconButtonMarkup } from "../../core/html/markup.js";
import { BUNNY_MARK_SVG, iconSvg } from "../../core/html/icons.js";
import { wireNotice } from "../../ui/primitives/notice.js";

const TOOLBAR_BUNNY_MARK_SVG = iconSvg("bunny", { size: 16 });

function webToolbarChrome() {
  return `${iconButtonMarkup({ id: "t-rail", title: "Documents · S", ariaLabel: "Toggle documents", ariaExpanded: "false", ariaControls: "web-rail", svgIconHtml: iconSvg("rail") })}`
    + `${iconButtonMarkup({ id: "t-new", title: "New document · N", ariaLabel: "New document", svgIconHtml: iconSvg("new") })}`;
}

export function mountWebShell() {
  document.documentElement.classList.add("web-canvas-active");
  document.body.classList.add("mode-canvas", "web-shell");
  document.body.innerHTML = `<div id="canvas-root">${CANVAS_SHELL}</div>
    <aside id="web-rail" class="web-rail" aria-label="Documents" tabindex="-1"></aside>
    <div id="composer-modal" class="composer-modal" hidden>
      <div class="composer-card" id="composer-card" tabindex="-1">
        <header class="composer-start-head">
          <span class="composer-title-mark" aria-hidden="true">${BUNNY_MARK_SVG}</span>
          <h1 id="composer-title">Start exploring</h1>
        </header>
        <!-- One field for all three ways in: a short line is a question, a lone
             address is a link, a long text is a document. What it was read as
             shows in the hint line and the primary button, and can be undone. -->
        <textarea id="composer-input" rows="1" autocomplete="off" spellcheck="true" placeholder="问一个问题，或粘贴链接、长文…" aria-label="问一个问题，或粘贴链接、长文" aria-describedby="composer-hint"></textarea>
        <div class="composer-foot">
          ${buttonMarkup({ bare: true, id: "composer-file", className: "composer-ghost", label: "打开文件", svgIconHtml: iconSvg("file", { size: 13 }) })}
          <span id="composer-hint" class="composer-hint" aria-live="polite"></span>
          ${buttonMarkup({ bare: true, id: "composer-primary", className: "web-primary", label: "开始" })}
        </div>
        <input id="file-md" type="file" accept=".md,.markdown,.pdf,.rabbithole,.html,text/markdown,text/plain,text/html,application/pdf,application/json" hidden>
        <div id="ingest-status" class="ingest-status" aria-live="polite" aria-atomic="true"></div>
      </div>
    </div>
    <div id="graph" class="graph-stage" aria-label="知识大图" hidden></div>
    <div id="blank-start" class="blank-start" hidden>
      <span id="blank-start-new-wrap" class="blank-start-new-wrap">${buttonMarkup({ bare: true, id: "blank-start-new", className: "blank-start-new", label: "New document", kbdHint: "N", svgIconHtml: iconSvg("plus") })}<span id="blank-start-status" class="blank-start-tooltip" role="tooltip">Set up AI before starting a document.</span></span>
      ${buttonMarkup({ bare: true, id: "blank-start-setup", className: "blank-start-setup", label: "Set up AI" })}
    </div>
    <div id="web-toast" class="web-toast"><span data-notice-message></span>${buttonMarkup({ bare: true, label: "Action", hidden: true, dataAttrs: { noticeAction: "" } })}${iconButtonMarkup({ bare: true, hidden: true, ariaLabel: "Close", svgIconHtml: iconSvg("close"), dataAttrs: { noticeDismiss: "" } })}</div>`;
  const notice = wireNotice(document.getElementById("web-toast"), { variant: "toast" });
  document.getElementById("tb-app")?.insertAdjacentHTML("afterbegin",
    `${iconButtonMarkup({ className: "toolbar-brand", id: "t-project", title: "回到大图 · M", ariaLabel: "回到大图", aria: { keyshortcuts: "M" }, svgIconHtml: TOOLBAR_BUNNY_MARK_SVG })}<span class="sep toolbar-brand-sep"></span>${webToolbarChrome()}`);
  return notice;
}

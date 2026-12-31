import { normalizeTag, normalizeTags, TAGS_NAMESPACE } from "../../core/hole/tags.js";
import { iconSvg } from "../../core/html/icons.js";
import { iconButtonMarkup } from "../../core/html/markup.js";
import { escapeHtml } from "../../core/utils.js";
import { closed, frozen, postBrowserEvent, rootId, viewOnly } from "../core.js";
import { createCleanupScope } from "../kit/scope.js";
import { openPopover } from "../primitives/popover.js";
import { cancelViewAnimation } from "./camera.js";
import { cardButton } from "./card-composer.js";
import { r } from "./runtime.js";

export function canEditTags(node) {
  return !!node && !node._ephemeral && !frozen && !closed && !viewOnly && node.id === rootId;
}

function saveTags(node, next) {
  const tags = normalizeTags(next);
  node.extensions = { ...node.extensions, [TAGS_NAMESPACE]: tags };
  postBrowserEvent({ type: "node_extensions_patch", node_id: node.id, namespace: TAGS_NAMESPACE, value: tags });
}

/*
 * Tags belong to a whole document, so only the root card's ⋯ menu offers
 * them. The editor is one anchored surface: the document's tags as pills,
 * a field that adds one on Enter, and the library's other tags to pick from.
 * Every change is saved at once, like every other card-menu action.
 */

let session = null;

export function openTagEditor(node, trigger) {
  if (!canEditTags(node)) return;
  closeTagEditor({ restoreFocus: false });
  const surface = document.getElementById("tagpop");
  const input = /** @type {HTMLInputElement} */ (document.getElementById("tag-input"));
  const list = surface.querySelector(".tag-pop-list");
  const suggest = document.getElementById("tag-suggest");
  cancelViewAnimation();
  const scope = createCleanupScope();
  session = { node, scope, surface, input, list, suggest, known: [], active: -1, popover: null };
  input.value = "";
  render();
  surface.classList.add("visible");
  session.popover = openPopover({
    trigger: trigger,
    surface: surface,
    placement: "bottom-end",
    initialFocus: input,
    onClose: function () {
      closeTagEditor({ restoreFocus: false, fromLayer: true });
    },
  });
  const current = session;
  scope.listen(input, "input", function () {
    current.active = -1;
    renderSuggestions();
  });
  scope.listen(input, "keydown", onKeydown);
  scope.listen(surface, "click", onClick);
  scope.listen(surface, "mousedown", function (e) {
    // Picking a suggestion or removing a pill keeps the caret in the field.
    if (e.target !== input) e.preventDefault();
  });
  // The editor is anchored to the card; a moving view dismisses it, exactly
  // as it dismisses the ⋯ menu it came from.
  scope.listen(document, "rh-view-change", function () {
    closeTagEditor({ restoreFocus: false });
  });
  Promise.resolve(r.lifecycle.hooks.knownTags())
    .then(function (tags) {
      if (session !== current) return;
      current.known = normalizeTags(tags);
      renderSuggestions();
    })
    .catch(function () {});
}

export function closeTagEditor(settings) {
  const current = session;
  if (!current) return;
  session = null;
  current.scope.dispose();
  current.surface.classList.remove("visible");
  current.input.setAttribute("aria-expanded", "false");
  current.input.removeAttribute("aria-activedescendant");
  if (!settings?.fromLayer) current.popover?.close(settings);
}

function tagsOf(node) {
  return normalizeTags(node.extensions && node.extensions[TAGS_NAMESPACE]);
}

function save(next) {
  const node = session.node;
  saveTags(node, next);
  render();
  session.popover?.update();
}

function addTag(value) {
  const tag = normalizeTag(value);
  if (!tag) return;
  session.input.value = "";
  save(tagsOf(session.node).concat(tag));
}

function removeTag(tag) {
  save(
    tagsOf(session.node).filter(function (existing) {
      return existing !== tag;
    }),
  );
}

function render() {
  const tags = tagsOf(session.node);
  session.list.replaceChildren();
  session.list.hidden = !tags.length;
  tags.forEach(function (tag) {
    const pill = document.createElement("span");
    pill.className = "tag-pill";
    pill.setAttribute("role", "listitem");
    const label = document.createElement("span");
    label.className = "tag-pill-label";
    label.textContent = tag;
    const remove = cardButton(
      iconButtonMarkup({
        bare: true,
        className: "tag-pill-remove",
        svgIconHtml: iconSvg("close", { size: 12 }),
        ariaLabel: "移除标签 " + tag,
        title: "移除",
        dataAttrs: { tag: tag },
      }),
    );
    pill.append(label, remove);
    session.list.appendChild(pill);
  });
  renderSuggestions();
}

function suggestions() {
  const query = normalizeTag(session.input.value).toLocaleLowerCase();
  const mine = new Set(
    tagsOf(session.node).map(function (tag) {
      return tag.toLocaleLowerCase();
    }),
  );
  return session.known
    .filter(function (tag) {
      const key = tag.toLocaleLowerCase();
      return !mine.has(key) && (!query || key.indexOf(query) !== -1);
    })
    .slice(0, 8);
}

function renderSuggestions() {
  const items = suggestions();
  const box = session.suggest;
  if (!items.length) {
    box.replaceChildren();
    box.hidden = true;
    session.active = -1;
    session.input.setAttribute("aria-expanded", "false");
    session.input.removeAttribute("aria-activedescendant");
    session.popover?.update();
    return;
  }
  box.hidden = false;
  session.input.setAttribute("aria-expanded", "true");
  box.innerHTML = items
    .map(function (tag, index) {
      return (
        (index === 0
          ? `<div class="tag-pop-label" role="presentation">${document.documentElement.lang.startsWith("zh") ? "已有标签" : "Existing tags"}</div>`
          : "") +
        '<div class="tag-option' +
        (index === session.active ? " active" : "") +
        '" role="option" id="tag-option-' +
        index +
        '" aria-selected="' +
        (index === session.active ? "true" : "false") +
        '" data-tag="' +
        escapeHtml(tag) +
        '">' +
        escapeHtml(tag) +
        "</div>"
      );
    })
    .join("");
  if (session.active >= 0) session.input.setAttribute("aria-activedescendant", "tag-option-" + session.active);
  else session.input.removeAttribute("aria-activedescendant");
  session.popover?.update();
}

function onKeydown(e) {
  const items = suggestions();
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    if (!items.length) return;
    e.preventDefault();
    const step = e.key === "ArrowDown" ? 1 : -1;
    session.active =
      session.active < 0 ? (step > 0 ? 0 : items.length - 1) : (session.active + step + items.length) % items.length;
    renderSuggestions();
  } else if (e.key === "Enter") {
    if (e.isComposing) return;
    e.preventDefault();
    if (session.active >= 0 && items[session.active]) addTag(items[session.active]);
    else addTag(session.input.value);
  } else if (e.key === "Backspace" && !session.input.value) {
    const tags = tagsOf(session.node);
    if (tags.length) {
      e.preventDefault();
      removeTag(tags[tags.length - 1]);
    }
  }
}

function onClick(e) {
  const target = e.target instanceof Element ? e.target : null;
  const remove = target && target.closest(".tag-pill-remove");
  if (remove) {
    removeTag(remove.getAttribute("data-tag") || "");
    session?.input.focus({ preventScroll: true });
    return;
  }
  const option = target && target.closest(".tag-option");
  if (option) {
    addTag(option.getAttribute("data-tag") || "");
    session?.input.focus({ preventScroll: true });
  }
}

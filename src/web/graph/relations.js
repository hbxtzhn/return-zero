import { buttonMarkup, iconButtonMarkup } from "../../core/html/markup.js";
import { iconSvg } from "../../core/html/icons.js";
import { escapeHtml } from "../../core/utils.js";

// The graph never runs a search. Only links that still have two live endpoints
// participate, and the document pair has one stroke until the user zooms in.
export function graphRelations({ docs, cards, world, container, el, curve, onOpen }) {
  const key = (hole, id) => JSON.stringify([hole, id]);
  const byId = new Map(cards.map((c) => [key(c.holeId, c.id), c]));
  const roots = new Map(cards.filter((c) => c.kind === "root").map((c) => [c.holeId, c]));
  const pairs = new Map();
  for (const doc of docs) for (const card of doc.cards) {
    const from = byId.get(key(doc.hole_id, card.id));
    if (!from) continue;
    for (const link of card.links || []) {
      const to = byId.get(key(link.holeId, link.nodeId));
      if (!to || from.holeId === to.holeId) continue;
      const id = JSON.stringify([from.holeId, to.holeId].sort());
      if (!pairs.has(id)) pairs.set(id, []);
      pairs.get(id).push({ from, to, link });
    }
  }
  if (!pairs.size) return null;
  const hits = new Map();
  function edge(a, b, records, level) {
    const d = curve(a, b, -0.14);
    const line = el("path", { class: `graph-relation ${level}`, d, "aria-hidden": "true" });
    const hit = el("path", { class: `graph-relation-hit ${level}`, d, tabindex: 0, role: "button",
      "aria-label": `${a.title} 与 ${b.title} · ${records.length === 1 ? records[0].link.type : records.length + " 条关联"}` });
    hits.set(hit, { line, records });
  }
  for (const pair of pairs.values()) {
    const { from, to } = pair[0];
    edge(roots.get(from.holeId), roots.get(to.holeId), pair, "overview");
    for (const record of pair) edge(record.from, record.to, [record], "detail");
  }
  const tools = document.createElement("div");
  tools.className = "graph-relations";
  tools.innerHTML = `<div class="graph-link-detail" hidden></div><div class="graph-link-modes" role="group" aria-label="大图连线">${["全部", "标签", "关联"].map((label, i) =>
    buttonMarkup({ label, ariaPressed: i === 0 ? "true" : "false", dataAttrs: { mode: ["all", "tags", "links"][i] } })).join("")}</div>`;
  container.appendChild(tools);
  const detail = /** @type {HTMLElement} */ (tools.firstElementChild);
  let active = null;
  function clear() {
    if (!active) return;
    active.line.classList.remove("chosen");
    active = null;
    world.classList.remove("relation-focus");
    for (const item of world.querySelectorAll(".relation-end")) item.classList.remove("relation-end");
    detail.hidden = true;
    detail.replaceChildren();
  }
  function select(target) {
    const hit = hits.get(target);
    clear();
    if (!hit) return false;
    active = hit;
    hit.line.classList.add("chosen");
    world.classList.add("relation-focus");
    for (const { from, to } of hit.records) {
      for (const card of [from, to]) {
        roots.get(card.holeId).shape.parentNode.classList.add("relation-end");
        if (card.kind !== "root") card.shape.classList.add("relation-end");
      }
    }
    const endpoint = (item, i, side) => buttonMarkup({ label: item.title, title: item.title, dataAttrs: { side, index: i } });
    detail.innerHTML = iconButtonMarkup({ ariaLabel: "取消聚焦", svgIconHtml: iconSvg("close"), dataAttrs: { clear: true } }) +
      hit.records.map(({ from, to, link }, i) => `<div>${endpoint(from, i, "from")}<span>→ ${escapeHtml(link.type)} →</span>${endpoint(to, i, "to")}</div>`).join("");
    detail.hidden = false;
    return true;
  }
  function setMode(mode) {
    clear();
    world.setAttribute("data-lines", mode);
    for (const option of tools.querySelectorAll("[data-mode]")) option.setAttribute("aria-pressed", String(option.getAttribute("data-mode") === mode));
  }
  tools.addEventListener("click", (event) => {
    const button = event.target instanceof Element && event.target.closest("button");
    if (!button) return;
    const { mode, index, side } = button.dataset;
    if (mode) setMode(mode);
    else if (side && active) {
      const record = active.records[Number(index)];
      const item = record[side];
      onOpen(item.holeId, item.id, side === "from" ? record.link.quote : record.link.passage);
    } else clear();
  });
  return {
    select, clear, setMode,
    zoom(scale) {
      const detailed = scale >= 1.35;
      if (world.classList.contains("show-card-links") !== detailed) clear();
      world.classList.toggle("show-card-links", detailed);
    },
  };
}

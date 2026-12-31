import { MIN_SCALE, MAX_SCALE, PINCH_MARGIN, wheelFactor, zoomBoundary } from "../../ui/kit/zoom-boundary.js";
import { layoutGraph } from "./layout.js";
import { versionedAssetUrl } from "../../ui/versioned-asset-url.js";
import { graphRelations } from "./relations.js";

/*
 * The knowledge graph: every document's root as a titled plate, its branch
 * cards as miniature cards, notes as dashed miniatures, tags as hubs. The
 * look is the canvas at a distance — hairlines, card fills, no colour until
 * the pointer lights a path back to its root.
 */

const SVGNS = "http://www.w3.org/2000/svg";
const FIT_PAD = 96, FIT_MAX = 1.25;

// Keep one pristine result for return trips. The renderer decorates its own
// copy with DOM objects. A change to any input, including a preview, misses.
let cached;
/** @param {import("./layout.js").GraphDocInput[]} docs @param {AbortSignal} signal */
export async function prepareGraph(docs, signal) {
  if (signal.aborted) return null;
  if (docs.length < 100 || typeof Worker === "undefined") return layoutGraph(docs);
  const key = JSON.stringify([...docs].sort((a,b) => a.hole_id.localeCompare(b.hole_id)));
  if (cached?.key === key) return structuredClone(cached.layout);
  cached = null;
  let worker;
  try {
    worker = new Worker(versionedAssetUrl("graph-worker.js"), { type: "module" });
    const layout = await new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => resolve(null), { once: true });
      worker.onmessage = event => resolve(event.data);
      worker.onerror = event => { event.preventDefault(); reject(new Error("Layout worker unavailable")); };
      worker.onmessageerror = reject;
      worker.postMessage(docs);
    });
    if (!layout || signal.aborted) return null;
    cached = { key, layout: structuredClone(layout) };
    return layout;
  } catch {
    return signal.aborted ? null : layoutGraph(docs);
  } finally {
    worker?.terminate();
  }
}

/**
 * @typedef {{ x: number, y: number, scale: number, lines: string }} GraphView
 * @param {{ container: HTMLElement, layout: ReturnType<typeof layoutGraph>, docs: import("./layout.js").GraphDocInput[], initialView?: GraphView, onOpen: (holeId: string, nodeId: string, passage?: string) => void | Promise<void>, onViewChange?: (scale: number) => void }} options
 */
export function mountGraph({ container, docs, layout, initialView, onOpen, onViewChange }) {
  const svg = /** @type {SVGSVGElement} */ (document.createElementNS(SVGNS, "svg"));
  svg.setAttribute("class", "graph-svg");
  svg.setAttribute("role", "group");
  svg.setAttribute("aria-label", "知识大图");
  const world = document.createElementNS(SVGNS, "g");
  world.setAttribute("class", "graph-world");
  svg.appendChild(world);
  const tip = document.createElement("div");
  tip.className = "graph-tip";
  tip.setAttribute("aria-hidden", "true");
  tip.hidden = true;
  container.replaceChildren(svg, tip);

  /** @param {string} name @param {Record<string, string | number>} attrs @param {string | null} [text] */
  function el(name, attrs, text = null) {
    const node = document.createElementNS(SVGNS, name);
    for (const key in attrs) node.setAttribute(key, String(attrs[key]));
    if (text != null) node.textContent = text;
    world.appendChild(node);
    return node;
  }
  /** @param {any} a @param {any} b @param {number} bend */
  function curve(a, b, bend) {
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2, dx = b.x - a.x, dy = b.y - a.y;
    return `M${a.x} ${a.y} Q${(mx - dy * bend).toFixed(1)} ${(my + dx * bend).toFixed(1)} ${b.x} ${b.y}`;
  }

  // Hairlines first, then everything that sits on them — as on the canvas.
  for (const edge of layout.tagEdges) el("path", { class: "graph-edge tag", d: curve(edge.from, edge.to, 0.08) });
  for (const edge of layout.branchEdges) edge.to.edge = el("path", { class: "graph-edge", d: curve(edge.from, edge.to, edge.bend) });
  let opening = false;
  async function open(holeId, nodeId, passage = "") {
    if (opening) return;
    opening = true;
    try { await onOpen(holeId, nodeId, passage); } finally { opening = false; }
  }
  const relations = graphRelations({ docs, cards: layout.cards, world, container, el, curve, onOpen: open });
  for (const hub of layout.hubs) {
    el("rect", { class: "graph-hub", x: hub.x - hub.w / 2, y: hub.y - hub.h / 2, width: hub.w, height: hub.h, rx: hub.h / 2 });
    el("text", { class: "graph-hub-text", x: hub.x + 1.5, y: hub.y + 4.3 }, hub.name);
  }
  /** @type {Map<SVGElement, any>} */
  const targets = new Map();
  for (const item of layout.cards) {
    const x = item.x - item.w / 2, y = item.y - item.h / 2;
    if (item.kind === "root") {
      const group = el("g", { class: "graph-plate-group", tabindex: 0, role: "link", "aria-label": `打开 ${item.title}`, "data-hole": item.holeId, "data-node": item.id });
      const plate = document.createElementNS(SVGNS, "rect");
      // optical: the plate wears the canvas inline radius at miniature scale.
      for (const [k, v] of Object.entries({ class: "graph-plate", x, y, width: item.w, height: item.h, rx: 5 })) plate.setAttribute(k, String(v));
      const label = document.createElementNS(SVGNS, "text");
      label.setAttribute("class", "graph-plate-text");
      label.setAttribute("x", String(item.x));
      label.setAttribute("y", String(item.y + 4));
      label.textContent = clip(item.title, item.w);
      group.append(plate, label);
      item.shape = plate;
      targets.set(group, item);
      continue;
    }
    // optical: a miniature card keeps the card corner at roughly a quarter scale.
    const shape = el("rect", { class: "graph-card" + (item.note ? " note" : ""), x, y, width: item.w, height: item.h, rx: 2.5,
      "data-hole": item.holeId, "data-node": item.id });
    item.shape = shape;
    targets.set(shape, item);
    if (!item.note) {
      el("path", { class: "graph-greek head", d: `M${x + 3.5} ${y + 4.5} h${(item.w * 0.42).toFixed(1)}` });
      el("path", { class: "graph-greek", d: `M${x + 3.5} ${y + 8.5} h${item.w - 7} M${x + 3.5} ${y + 11.5} h${((item.w - 7) * 0.7).toFixed(1)}` });
    }
  }

  // ---- lighting a path ------------------------------------------------------
  /** @type {Element[]} */
  let lit = [];
  /** @param {any} item */
  function light(item, preview = false) {
    for (const node of lit) node.classList.remove("lit");
    lit = [];
    if (!item) {
      tip.hidden = true;
      return;
    }
    for (let cursor = item; cursor; cursor = cursor.parent) {
      cursor.shape.classList.add("lit");
      lit.push(cursor.shape);
      if (cursor.edge) {
        cursor.edge.classList.add("lit");
        lit.push(cursor.edge);
      }
    }
    if (!preview && item.kind === "root") {
      tip.hidden = true;
      return;
    }
    tip.classList.toggle("preview", preview);
    tip.textContent = item.title;
    if (preview) {
      if (item.preview) {
        const text = document.createElement("div");
        text.textContent = item.preview;
        tip.appendChild(text);
      }
    }
    tip.hidden = false;
    placeTip(item);
  }
  /** @param {any} item */
  function placeTip(item) {
    const box = item.shape.getBoundingClientRect();
    const host = container.getBoundingClientRect();
    const width = tip.offsetWidth, height = tip.offsetHeight;
    // The label sits on the side away from its document's plate, so it never
    // covers the path it is lighting.
    let root = item;
    while (root.parent) root = root.parent;
    const awayRight = item.x >= root.x;
    const right = awayRight ? box.right + 8 + width <= host.right - 8 : box.left - 8 - width < host.left + 8;
    const left = right ? box.right + 8 : Math.max(host.left + 8, box.left - 8 - width);
    const top = Math.min(host.bottom - height - 8, Math.max(host.top + 8, box.top + box.height / 2 - height / 2));
    const beside = Math.min(host.right - width - 8, left);
    const below = box.bottom + 8 + height <= host.bottom ? box.bottom + 8 : box.top - 8 - height;
    const overlaps = beside < box.right && beside + width > box.left;
    tip.style.transform = `translate(${Math.round(Math.max(8, beside - host.left))}px, ${Math.round((overlaps ? below : top) - host.top)}px)`;
  }
  /** @param {EventTarget | null} target */
  function itemAt(target) {
    let node = /** @type {Element | null} */ (target instanceof Element ? target : null);
    while (node && node !== svg) {
      const item = targets.get(/** @type {SVGElement} */ (node));
      if (item) return item;
      node = node.parentElement;
    }
    return null;
  }

  // ---- camera ----------------------------------------------------------------
  const view = { x: 0, y: 0, scale: 1 };
  let userMoved = false;
  let lastSize = container.getBoundingClientRect();
  function apply() {
    world.setAttribute("transform", `translate(${view.x.toFixed(2)} ${view.y.toFixed(2)}) scale(${view.scale.toFixed(4)})`);
    relations?.zoom(view.scale);
    onViewChange?.(view.scale);
  }
  function fit() {
    const rect = container.getBoundingClientRect();
    const { minX, minY, maxX, maxY } = layout.bounds;
    const width = Math.max(1, maxX - minX), height = Math.max(1, maxY - minY);
    view.scale = clamp(Math.min((rect.width - FIT_PAD) / width, (rect.height - FIT_PAD) / height, FIT_MAX));
    view.x = rect.width / 2 - ((minX + maxX) / 2) * view.scale;
    view.y = rect.height / 2 - ((minY + maxY) / 2) * view.scale;
    userMoved = false;
    lastSize = rect;
    apply();
  }
  // Resolve the actual shape at the zoom anchor. A tag, edge or gap never
  // chooses a nearby document, even when the camera hits the limit.
  function zoomTarget(clientX, clientY, beyond) {
    const item = view.scale >= 1.7 && itemAt(document.elementFromPoint(clientX, clientY));
    light(item, !!item);
    if (item && beyond) void open(item.holeId, item.id);
  }
  /** @param {number} clientX @param {number} clientY @param {number} factor */
  function zoomAt(clientX, clientY, factor) {
    const rect = container.getBoundingClientRect();
    const px = clientX - rect.left, py = clientY - rect.top;
    const atLimit = view.scale === MAX_SCALE;
    const next = clamp(view.scale * factor);
    const wx = (px - view.x) / view.scale, wy = (py - view.y) / view.scale;
    view.scale = next;
    view.x = px - wx * next;
    view.y = py - wy * next;
    userMoved = true;
    apply();
    if (factor > 1) zoomTarget(clientX, clientY, atLimit);
    else light(null);
  }
  /** @param {number} factor */
  function zoomBy(factor) {
    const rect = container.getBoundingClientRect();
    zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, factor);
  }
  function resetZoom() {
    zoomBy(1 / view.scale);
  }

  // The canvas's own gestures, its parameters reused: a drag or a plain wheel
  // pans; Ctrl+wheel (a trackpad pinch arrives as one) zooms about the
  // pointer with the same bounded step. Two fingers pinch about their midpoint,
  // and lifting one flows into a one-finger pan.
  const PAN_SLOP = 3;
  /** @type {Map<number, { x: number, y: number }>} */
  const pointers = new Map();
  /** @type {any} */
  let gesture = null;
  /** Capture can be refused (a pointer the browser no longer tracks); the gesture goes on without it. */
  function capture(id) {
    try {
      svg.setPointerCapture(id);
    } catch {}
  }
  function beginPan(id, point, moved) {
    gesture = { kind: "pan", id, x: point.x, y: point.y, vx: view.x, vy: view.y, moved };
    if (moved) container.classList.add("panning");
  }
  function beginPinch() {
    const [a, b] = Array.from(pointers.values());
    const rect = container.getBoundingClientRect();
    const midX = (a.x + b.x) / 2 - rect.left, midY = (a.y + b.y) / 2 - rect.top;
    gesture = {
      kind: "pinch",
      ids: Array.from(pointers.keys()).slice(0, 2),
      distance: Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)),
      scale: view.scale,
      anchor: { x: (midX - view.x) / view.scale, y: (midY - view.y) / view.scale },
    };
    container.classList.remove("panning");
    light(null);
  }
  /** @param {PointerEvent} e */
  function onPointerDown(e) {
    if (e.pointerType !== "touch" && e.button !== 0) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2 && e.pointerType === "touch") {
      capture(e.pointerId);
      beginPinch();
      return;
    }
    if (pointers.size === 1) beginPan(e.pointerId, { x: e.clientX, y: e.clientY }, false);
  }
  /** @param {PointerEvent} e */
  function onPointerMove(e) {
    if (opening) return;
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (gesture?.kind === "pinch") {
      const a = pointers.get(gesture.ids[0]), b = pointers.get(gesture.ids[1]);
      if (!a || !b) return;
      const rect = container.getBoundingClientRect();
      const requested = gesture.scale * Math.hypot(b.x - a.x, b.y - a.y) / gesture.distance;
      const next = clamp(requested);
      view.scale = next;
      view.x = (a.x + b.x) / 2 - rect.left - gesture.anchor.x * next;
      view.y = (a.y + b.y) / 2 - rect.top - gesture.anchor.y * next;
      userMoved = true;
      apply();
      zoomTarget((a.x + b.x) / 2, (a.y + b.y) / 2, requested > MAX_SCALE * (1 + PINCH_MARGIN));
      return;
    }
    if (gesture?.kind === "pan" && e.pointerId === gesture.id) {
      const dx = e.clientX - gesture.x, dy = e.clientY - gesture.y;
      if (!gesture.moved && Math.hypot(dx, dy) > PAN_SLOP) {
        gesture.moved = true;
        capture(e.pointerId);
        container.classList.add("panning");
        light(null);
      }
      if (gesture.moved) {
        view.x = gesture.vx + dx;
        view.y = gesture.vy + dy;
        userMoved = true;
        apply();
      }
      return;
    }
    light(itemAt(e.target), view.scale >= 1.7);
  }
  /** @param {PointerEvent} e */
  function onPointerUp(e) {
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    if (gesture?.kind === "pinch") {
      const [id] = Array.from(pointers.keys());
      if (id !== undefined) beginPan(id, /** @type {{ x: number, y: number }} */ (pointers.get(id)), true);
      else gesture = null;
      if (id === undefined) container.classList.remove("panning");
      return;
    }
    if (!gesture || e.pointerId !== gesture.id) return;
    const moved = gesture.moved;
    gesture = null;
    container.classList.remove("panning");
    if (moved || e.type === "pointercancel") return;
    if (relations?.select(e.target)) return;
    const item = itemAt(e.target);
    if (item) void open(item.holeId, item.id);
  }
  function onPointerLeave() {
    if (!gesture) light(null);
  }
  const crossedZoomBoundary = zoomBoundary();
  /** @param {WheelEvent} e */
  function onWheel(e) {
    e.preventDefault();
    if (opening) return;
    const unit = e.deltaMode === 1 ? 16 : 1;
    const atLimit = e.ctrlKey && e.deltaY < 0 && view.scale === MAX_SCALE;
    if (!crossedZoomBoundary(e, atLimit) && atLimit) return;
    if (e.ctrlKey) {
      zoomAt(e.clientX, e.clientY, wheelFactor(e));
      return;
    }
    view.x -= e.deltaX * unit;
    view.y -= e.deltaY * unit;
    userMoved = true;
    apply();
    light(null);
  }
  /** @param {KeyboardEvent} e */
  function onKeyDown(e) {
    if (e.key === "Escape") relations?.clear();
    if (e.key !== "Enter" && e.key !== " ") return;
    if (relations?.select(e.target)) { e.preventDefault(); return; }
    const item = itemAt(e.target);
    if (!item) return;
    e.preventDefault();
    void open(item.holeId, item.id);
  }
  /** @param {FocusEvent} e */
  function onFocusIn(e) {
    light(itemAt(e.target));
  }
  function onResize() {
    light(null);
    const next = container.getBoundingClientRect();
    if (next.width <= 0 || next.height <= 0) return;
    if (!userMoved) {
      fit();
      return;
    }
    if (lastSize.width > 0 && lastSize.height > 0) {
      view.x += (next.width - lastSize.width) / 2;
      view.y += (next.height - lastSize.height) / 2;
      apply();
    }
    lastSize = next;
  }

  svg.addEventListener("pointerdown", onPointerDown);
  svg.addEventListener("pointermove", onPointerMove);
  svg.addEventListener("pointerup", onPointerUp);
  svg.addEventListener("pointercancel", onPointerUp);
  svg.addEventListener("pointerleave", onPointerLeave);
  svg.addEventListener("wheel", onWheel, { passive: false });
  svg.addEventListener("keydown", onKeyDown);
  svg.addEventListener("focusin", onFocusIn);
  window.addEventListener("resize", onResize);
  if (initialView && [initialView.x, initialView.y, initialView.scale].every(Number.isFinite)) {
    view.x = initialView.x;
    view.y = initialView.y;
    view.scale = clamp(initialView.scale);
    userMoved = true;
    lastSize = container.getBoundingClientRect();
    apply();
    if (["tags", "links"].includes(initialView.lines)) {
      relations?.setMode(initialView.lines);
    }
  } else fit();

  return {
    snapshot: () => ({ ...view, lines: world.getAttribute("data-lines") || "all" }),
    zoomBy,
    resetZoom,
    fit,
    get scale() { return view.scale; },
    dispose() {
      window.removeEventListener("resize", onResize);
      container.replaceChildren();
    },
  };
}

/** @param {number} value */
function clamp(value) {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, value || 1));
}

/** Plates are capped in width; a long title ends in an ellipsis instead of spilling. @param {string} title @param {number} width */
function clip(title, width) {
  const text = String(title || "Untitled");
  if (width < 220) return text;
  let out = "", used = 18;
  for (const ch of text) {
    used += ch.charCodeAt(0) > 255 ? 11 : 6.2;
    if (used > 210) return out + "…";
    out += ch;
  }
  return out;
}

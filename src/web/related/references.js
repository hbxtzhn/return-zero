import { iconButtonMarkup } from "../../core/html/markup.js";
import { iconSvg } from "../../core/html/icons.js";
import {
  CANVAS_BASE,
  fontPx,
  MAX_FS,
  MIN_FS,
  MIN_SCALE,
  mode,
  normalizeFontScale,
  view,
  world,
} from "../../ui/core.js";
import { onPreferenceChange } from "../../ui/preferences.js";
import { animateView, cancelViewAnimation, screenToWorld, visibleCanvasRect } from "../../ui/canvas/camera.js";
import { raiseCard } from "../../ui/canvas/shared.js";
import { enableCardGesture } from "../../ui/canvas/gestures.js";
import styles from "../../ui/hosts/live/reference-style.js";
import { outputLanguage } from "../settings/settings.js";
import { beside, MAX_REFS, REFS, referencesOf, refKey, snapRect } from "./reference-layout.js";
import { releaseReference, renderReference, restoreReferenceScroll } from "./reference-content.js";

const t = (zh, en) => (outputLanguage() === "en" ? en : zh);
const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
function measure(el) {
  const rect = el.getBoundingClientRect();
  return { ...screenToWorld(rect.left, rect.top), w: rect.width / view.scale, h: rect.height / view.scale };
}
function boxes(excluded = [], visibleOnly = false) {
  const omit = new Set(excluded),
    result = [];
  const room = visibleCanvasRect();
  for (const el of world.querySelectorAll(":scope > .card")) {
    if (omit.has(el)) continue;
    const r = el.getBoundingClientRect();
    if (
      !r.width ||
      !r.height ||
      (visibleOnly && (r.right < room.left || r.left > room.right || r.bottom < room.top || r.top > room.bottom))
    )
      continue;
    result.push({ ...screenToWorld(r.left, r.top), w: r.width / view.scale, h: r.height / view.scale });
  }
  return result;
}

function snap(el, excluded, resizing = false) {
  const targets = boxes(excluded, true);
  if (!targets.length) return null;
  const origin = measure(el);
  const lines = [document.createElement("i"), document.createElement("i")];
  for (const line of lines) line.className = "canvas-snap";
  function guide(line, hit, vertical) {
    if (!hit) return line.remove();
    const [left, top, width, height] = vertical
      ? [hit.at, hit.from, 1 / view.scale, hit.to - hit.from]
      : [hit.from, hit.at, hit.to - hit.from, 1 / view.scale];
    Object.assign(line.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
    if (!line.isConnected) {
      raiseCard(line);
      world.append(line);
    }
  }
  function end() {
    for (const line of lines) line.remove();
  }
  return {
    end,
    adjust(x, y, free) {
      if (free) {
        end();
        return null;
      }
      const rect = resizing ? { ...origin, w: x - origin.x, h: y - origin.y } : { ...origin, x, y };
      const delta = snapRect(rect, targets, view.scale, resizing);
      guide(lines[0], delta.vertical, true);
      guide(lines[1], delta.horizontal, false);
      return delta;
    },
  };
}

function focus(ref, partner = ref) {
  const area = visibleCanvasRect();
  const x = Math.min(ref.x, partner.x),
    y = Math.min(ref.y, partner.y);
  const w = Math.max(ref.x + ref.w, partner.x + partner.w) - x,
    h = Math.max(ref.y + ref.h, partner.y + partner.h) - y;
  const scale = Math.max(MIN_SCALE, Math.min(view.scale, (area.width - 56) / w, (area.height - 56) / h));
  animateView(
    area.left + area.width / 2 - (x + w / 2) * scale,
    area.top + area.height / 2 - (y + h / 2) * scale,
    scale,
    { source: "pointer" },
  );
}

// A reference participates in camera gestures but has no editable canvas node,
// branch, generation context or asset namespace in the destination document.
export function createReferences({ host, hole, store, canWrite, navigate, signal }) {
  const id = hole.hole_id,
    root = hole.root_id;
  const saved = hole.nodes.find((n) => n.id === root)?.extensions?.[REFS];
  const refs = referencesOf(saved, id),
    cards = new Map(),
    loading = new Map();
  const guest = !canWrite(),
    guestKey = "sl-reference-layout:" + id;
  const style = document.createElement("style");
  style.textContent = styles;
  let railDrag = "",
    surfaceId = 0;
  const notice = (message) => host.onToast?.({ message });
  const active = () => !signal.aborted && !host.disposed;
  const waiting = new Map();
  const observer = new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting } of entries) {
        if (!isIntersecting) continue;
        observer.unobserve(target);
        const render = waiting.get(target);
        waiting.delete(target);
        if (render && active()) void render();
      }
    },
    { rootMargin: "320px" },
  );
  function persist() {
    if (!active()) return;
    const value = Array.from(refs.values(), (ref) => ({ ...ref }));
    if (guest) {
      try {
        sessionStorage.setItem(guestKey, JSON.stringify({ base: JSON.stringify(saved || []), value }));
      } catch {
        /* This tab can still read. */
      }
    } else if (canWrite() && host.patchExtension(root, REFS, value)) {
      void host.flushSave().catch(() => {
        if (active())
          notice(
            t(
              "画布布局未保存，请检查连接或重新打开文档。",
              "Could not save the layout. Check the connection or reopen the document.",
            ),
          );
      });
    }
  }
  function load(holeId) {
    if (!loading.has(holeId))
      loading.set(
        holeId,
        store.loadHole(holeId, { reference: true }).finally(() => loading.delete(holeId)),
      );
    return loading.get(holeId);
  }
  function attach(ref, documentPromise = null) {
    const key = refKey(ref),
      surface = `reference-${++surfaceId}`,
      assets = new Map();
    const el = document.createElement("article");
    el.className = "card canvas-reference";
    el.setAttribute("data-custom-copy", "");
    el.dataset.sourceHole = ref.holeId;
    el.dataset.sourceNode = ref.nodeId;
    const button = (name, icon, label) =>
      iconButtonMarkup({
        bare: true,
        className: "card-btn",
        title: label,
        ariaLabel: label,
        svgIconHtml: iconSvg(icon),
        dataAttrs: { ref: name },
      });
    el.innerHTML = `<div class="card-head">${iconSvg("link", { size: 14 })}<span class="card-title"></span><span class="ref-state"></span>${button("open", "arrow", t("打开来源文章", "Open source"))}${button("remove", "close", t("从画布移除引用", "Remove reference"))}</div><div class="card-body" tabindex="0"><div class="md"></div></div><div class="card-resize"></div>`;
    const head = el.querySelector(".card-head"),
      title = el.querySelector(".card-title"),
      status = el.querySelector(".ref-state");
    const open = /** @type {HTMLButtonElement} */ (el.querySelector('[data-ref="open"]'));
    const body = el.querySelector(".card-body"),
      content = /** @type {HTMLElement} */ (el.querySelector(".md"));
    const scrollKey = `sl-reference-scroll:${id}:${key}`;
    const live = () => active() && cards.get(key)?.el === el;
    function layout() {
      Object.assign(el.style, { left: `${ref.x}px`, top: `${ref.y}px`, width: `${ref.w}px`, height: `${ref.h}px` });
      content.style.fontSize = `${fontPx(CANVAS_BASE, ref.font)}px`;
    }
    let restoring;
    function remove() {
      restoring?.stop();
      observer.unobserve(el);
      waiting.delete(el);
      releaseReference(assets, surface);
      el.remove();
      cards.delete(key);
    }
    cards.set(key, { el, layout, remove });
    title.textContent = t("正在读取引用…", "Loading reference…");
    head.setAttribute("title", t("拖动对齐 · 按 Ctrl / ⌘ 自由移动", "Drag to align · Ctrl/⌘ for free movement"));
    open.disabled = true;
    open.onclick = () => navigate(ref.holeId, ref.nodeId);
    el.querySelector('[data-ref="remove"]').addEventListener("click", () => {
      if (!live()) return;
      remove();
      refs.delete(key);
      persist();
      try {
        sessionStorage.removeItem(scrollKey);
      } catch {
        /* optional */
      }
    });
    raiseCard(el);
    for (const resizing of [false, true]) {
      const handle = resizing ? el.querySelector(".card-resize") : head;
      if (resizing)
        handle.setAttribute("title", t("拖动调整大小 · Alt 同步缩放文字", "Resize · Alt to scale text too"));
      let start, align, proportional;
      enableCardGesture(ref, handle, {
        stopPropagation: true,
        accept(e) {
          if (e.target.closest("button") || !live()) return false;
          cancelViewAnimation();
          start = { ...ref };
          proportional = resizing && e.altKey;
          align = !proportional && snap(el, [el], resizing);
          return true;
        },
        anchor: () => (resizing ? { x: ref.x + ref.w, y: ref.y + ref.h } : ref),
        apply(_, x, y, free) {
          const delta = align ? align.adjust(x, y, free) : null;
          x += delta?.dx || 0;
          y += delta?.dy || 0;
          if (!resizing) {
            ref.x = clamp(x, -1e6, 1e6);
            ref.y = clamp(y, -1e6, 1e6);
          } else if (proportional) {
            const { w, h, font } = start;
            const ratio = ((x - ref.x) * w + (y - ref.y) * h) / (w * w + h * h);
            const scale = clamp(
              ratio,
              Math.max(MIN_FS / font, 240 / w, 160 / h),
              Math.min(MAX_FS / font, 6000 / w, 6000 / h),
            );
            ref.w = w * scale;
            ref.h = h * scale;
            ref.font = normalizeFontScale(font * scale);
          } else {
            ref.w = clamp(x - ref.x, 240, 6000);
            ref.h = clamp(y - ref.y, 160, 6000);
          }
          layout();
          return [];
        },
        commit() {
          align?.end?.();
          if (live() && JSON.stringify(start) !== JSON.stringify(ref)) persist();
        },
      });
    }
    layout();
    world.append(el);
    if (documentPromise) void render();
    else {
      // Opening a large workspace should only fetch nearby source documents.
      waiting.set(el, render);
      observer.observe(el);
    }
    async function render() {
      try {
        const doc = await (documentPromise || load(ref.holeId));
        if (!live()) return;
        const node = doc?.nodes.find((n) => n.id === ref.nodeId && n.status === "answered");
        if (!node) throw new Error("Unavailable");
        title.textContent = node.id === doc.root_id ? doc.title : `${doc.title} › ${node.title}`;
        title.setAttribute("title", title.textContent);
        open.disabled = false;
        const description = await renderReference({
          node,
          holeId: ref.holeId,
          store,
          content,
          assets,
          surface,
          live,
          t,
        });
        if (!live()) return;
        status.textContent = description;
        try {
          restoring = restoreReferenceScroll(body, content, Number(sessionStorage.getItem(scrollKey)));
        } catch {
          /* optional */
        }
        body.addEventListener(
          "scroll",
          () => {
            if (!live() || restoring?.pending) return;
            try {
              sessionStorage.setItem(scrollKey, String(body.scrollTop));
            } catch {
              /* optional */
            }
          },
          { passive: true },
        );
      } catch {
        if (!live()) return;
        title.textContent = t("引用暂不可用", "Reference unavailable");
        content.textContent = t(
          "来源可能已移除或无法读取。重新打开画布可重试。",
          "Source removed or unavailable. Reopen the canvas to retry.",
        );
      }
    }
  }
  async function place(holeId, nodeId, anchorId, point = null) {
    if (!active() || mode !== "canvas" || (host.store?.documentId || id) === holeId) return;
    try {
      const doc = await load(holeId);
      if (!active() || mode !== "canvas") return;
      const target = nodeId || doc?.root_id;
      if (!doc?.nodes.some((n) => n.id === target && n.status === "answered")) throw new Error("Unavailable");
      const key = refKey({ holeId, nodeId: target });
      const anchorEl = world.querySelector(`.card[data-id="${CSS.escape(anchorId)}"]`);
      const anchor = anchorEl?.getBoundingClientRect().width
        ? measure(anchorEl)
        : { ...screenToWorld(innerWidth / 2, innerHeight / 2), w: 0, h: 0 };
      if (refs.has(key)) {
        raiseCard(cards.get(key).el);
        focus(refs.get(key), anchor);
        return;
      }
      if (refs.size >= MAX_REFS) return notice(t("此画布引用已达上限。", "Reference limit reached."));
      const size = { w: clamp(anchor.w || 480, 360, 600), h: clamp(anchor.h || 540, 380, 740) };
      const obstacles = boxes();
      const position = point ? { x: point.x - size.w / 2, y: point.y - 22 } : beside(anchor, obstacles, size);
      if (point && !point.free) {
        const { dx, dy } = snapRect({ ...position, ...size }, obstacles, view.scale);
        position.x += dx;
        position.y += dy;
      }
      const ref = { holeId, nodeId: target, ...position, ...size, font: 1 };
      refs.set(key, ref);
      attach(ref, Promise.resolve(doc));
      persist();
      if (!point) focus(ref, anchor);
    } catch {
      if (active()) notice(t("无法读取引用来源。", "Unable to read the source."));
    }
  }
  function mount() {
    const unsubscribe = onPreferenceChange((kind) => {
      if (kind === "reading-scale") for (const card of cards.values()) card.layout();
    });
    signal.addEventListener("abort", unsubscribe, { once: true });
    document.head.append(style);
    if (guest)
      try {
        const prior = JSON.parse(sessionStorage.getItem(guestKey) || "null");
        if (prior?.base === JSON.stringify(saved || []) && Array.isArray(prior.value)) {
          refs.clear();
          for (const [key, ref] of referencesOf(prior.value, id)) refs.set(key, ref);
        } else if (prior) sessionStorage.removeItem(guestKey);
      } catch {
        /* optional */
      }
    for (const ref of refs.values()) attach(ref);
    const rail = document.getElementById("web-rail"),
      viewport = document.getElementById("viewport");
    rail?.addEventListener(
      "dragstart",
      (e) => {
        const row = e.target instanceof Element && e.target.closest(".rail-open")?.closest(".rail-row");
        if (!row || mode !== "canvas" || !e.dataTransfer) return;
        railDrag = row.getAttribute("data-hole");
        e.dataTransfer.effectAllowed = "copy";
        e.dataTransfer.setData("application/x-return-zero-reference", railDrag);
      },
      { signal },
    );
    rail?.addEventListener(
      "dragend",
      () => {
        railDrag = "";
      },
      { signal },
    );
    viewport.addEventListener(
      "dragover",
      (e) => {
        if (!railDrag || mode !== "canvas") return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      },
      { signal },
    );
    viewport.addEventListener(
      "drop",
      (e) => {
        if (!railDrag || mode !== "canvas") return;
        e.preventDefault();
        void place(railDrag, null, root, { ...screenToWorld(e.clientX, e.clientY), free: e.ctrlKey || e.metaKey });
        railDrag = "";
      },
      { signal },
    );
  }
  function tidy() {
    if (!refs.size) return;
    const existing = boxes([...cards.values()].map((c) => c.el));
    if (!existing.length) return;
    const left = Math.max(...existing.map((b) => b.x + b.w)) + 16,
      top = Math.min(...existing.map((b) => b.y));
    let x = left,
      y = top,
      next = top;
    const before = Array.from(refs, ([key, {x, y}]) => ({key, x, y}));
    const cols = Math.ceil(Math.sqrt(refs.size));
    let col = 0;
    for (const [key, ref] of refs) {
      ref.x = x;
      ref.y = y;
      cards.get(key).layout();
      x += ref.w + 16;
      next = Math.max(next, y + ref.h + 16);
      if (++col === cols) {
        col = 0;
        x = left;
        y = next;
      }
    }
    persist();
    return () => {
      for (const {key, x, y} of before) {
        if (!refs.has(key)) continue;
        Object.assign(refs.get(key), {x, y});
        cards.get(key)?.layout();
      }
      persist();
    };
  }
  signal.addEventListener(
    "abort",
    () => {
      observer.disconnect();
      for (const card of cards.values()) card.remove();
      style.remove();
    },
    { once: true },
  );
  return { mount, place, snap, tidy, bounds: () => refs.values() };
}

import { whenViewAnimationSettled } from "../../ui/canvas/camera.js";
import { holdFullLayout, setScrollPlace } from "../../ui/scroll-position.js";
import { locationOf } from "./source-range.js";

function links(doc, href) {
  return Array.from(doc.querySelectorAll("a[href]")).filter(a => a.href === href);
}

// Keep the exact occurrence, even when the same permalink is repeated later
// in the source list. Avoid retaining a DOM reference across re-renders.
export function citationView(link) {
  return { citation: links(link.closest(".doc-content"), link.href).indexOf(link), href: link.href };
}

function matchingLink(doc, source, view) {
  const exact = links(doc, view.href);
  if (exact.length) return exact[view.citation] || exact[0];
  const target = locationOf(source, view.href);
  if (!target) return;
  return Array.from(doc.querySelectorAll("a[href]")).find(a => {
    const range = locationOf(source, a.href);
    return range && range.path === target.path && range.start <= target.end && range.end >= target.start;
  });
}

export function createRevealer() {
  let revealed, expiry;
  return async function revealSource(id, source, view, active) {
    await whenViewAnimationSettled();
    if (!active()) return;
    const card = document.querySelector(`.card[data-id="${CSS.escape(id)}"]`);
    const body = card?.querySelector(".card-body"),
      doc = body?.querySelector(".doc-content");
    if (!doc || !(body instanceof HTMLElement)) return;
    const call = view.call;
    const target = call
      ? doc.querySelector("pre")
      : matchingLink(doc, source, view);
    if (!target) return;
    const release = holdFullLayout(body);
    try {
      const box = body.getBoundingClientRect();
      const scale = box.height / body.offsetHeight || 1;
      let offset = (target.getBoundingClientRect().top - box.top) / scale;
      if (call) {
        const first = parseInt(target.dataset.lines, 10);
        if (!Number.isInteger(first) || call < first || call >= first + target.dataset.lines.split("\n").length) return;
        const line = call - first;
        target.style.setProperty("--call-line", String(line));
        offset += line * parseFloat(getComputedStyle(target).lineHeight);
      }
      setScrollPlace(body, body.scrollTop + offset - (box.height * 0.34) / scale);
      clearTimeout(expiry);
      revealed?.classList.remove("repo-revealed");
      revealed = target;
      target.classList.add("repo-revealed");
      expiry = setTimeout(() => {
        target.classList.remove("repo-revealed");
        revealed = null;
      }, 3200);
    } finally {
      release();
    }
  };
}

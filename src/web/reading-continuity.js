import { mode } from "../ui/core.js";
import { readerScroller } from "../ui/reader.js";
import { captureContentPosition, restoreContentPosition } from "../ui/scroll-position.js";

// A late diagram or font can move the paragraph after the surface has changed.
// Only correct the initial layout, never a scroll the reader has taken over.
export function readingContinuity(signal) {
  let cancel = () => {};
  const stop = () => cancel();
  const interactions = ["wheel", "pointerdown", "touchstart", "keydown", "selectstart", "click"];
  for (const type of interactions) {
    document.addEventListener(type, stop, { capture: true, passive: true });
  }
  signal.addEventListener("abort", () => {
    for (const type of interactions) document.removeEventListener(type, stop, true);
    stop();
  }, { once: true });
  const viewport = window.visualViewport;
  let padded = null;
  function clearKeyboardRoom() {
    padded?.style.removeProperty("padding-bottom");
    padded = null;
  }
  function keepComposerVisible() {
    const field = document.activeElement;
    if (!(field instanceof HTMLTextAreaElement) || field.id !== "composer-text" || !viewport) return;
    const scroller = field.closest(".pane-scroll");
    if (!(scroller instanceof HTMLElement)) return;
    stop();
    const bottom = viewport.height + viewport.offsetTop;
    const room = scroller.getBoundingClientRect().bottom - bottom;
    if (padded !== scroller || room <= 0) clearKeyboardRoom();
    if (room > 0 && viewport.scale === 1) {
      padded = scroller;
      scroller.style.paddingBottom = Math.ceil(room + 16) + "px";
    }
    const overflow = field.getBoundingClientRect().bottom + 12 - bottom;
    if (overflow > 0) scroller.scrollTop += overflow;
  }
  signal.addEventListener("abort", clearKeyboardRoom, {once:true});
  document.addEventListener("focusout", event => {
    if (event.target instanceof Element && event.target.closest("#composer") &&
        !(event.relatedTarget instanceof Element && event.relatedTarget.closest("#composer"))) clearKeyboardRoom();
  }, {signal});
  viewport?.addEventListener("scroll", keepComposerVisible, { signal });
  viewport?.addEventListener("resize", keepComposerVisible, { signal });
  document.addEventListener("focusin", keepComposerVisible, { signal });

  return (node, from, entering = false, explicit = false) => {
    stop();
    if (!node || signal.aborted) return;
    const surface = mode;
    const scroll = surface === "canvas" ? node.bodyEl : readerScroller(node.id);
    if (!scroll) return;
    const content = scroll.querySelector(".doc-content");
    if (!content || content.classList.contains("rh-pdf")) return;
    let cue, observer, timer;
    const frame = requestAnimationFrame(() => {
      if (!content.isConnected || mode !== surface) return;
      const rect = scroll.getBoundingClientRect();
      const visible = el => {
        const b = el.getBoundingClientRect();
        return b.height && b.bottom > rect.top + (surface === "canvas" ? 0 : 44) && b.top < rect.bottom;
      };
      if (!entering) {
        // Closing a branch must never pull a parent back to an offscreen quote.
        cue = from ? Array.from(content.querySelectorAll(`mark[data-child="${CSS.escape(from)}"]`)).find(el => explicit || visible(el))
          : Array.from(content.children).find(visible);
        cue?.classList.add("reading-return");
      }
      if (!explicit && scroll.scrollTop > 0 && typeof ResizeObserver === "function") {
        const position = captureContentPosition(scroll);
        let height = content.offsetHeight;
        observer = new ResizeObserver(() => {
          if (height === content.offsetHeight || !content.isConnected || surface !== mode) return;
          height = content.offsetHeight;
          if (document.activeElement?.id !== "composer-text") restoreContentPosition(scroll, position);
        });
        observer.observe(content);
      }
      timer = setTimeout(stop, 1500);
    });
    cancel = () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      observer?.disconnect();
      cue?.classList.remove("reading-return");
      cancel = () => {};
    };
  };
}

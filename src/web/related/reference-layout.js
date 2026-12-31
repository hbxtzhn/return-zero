// Only the link and its geometry belong to the destination document.
export const REFS = "canvas_references";
export const MAX_REFS = 32;
export const refKey = (ref) => JSON.stringify([ref.holeId, ref.nodeId]);
const bounded = (n, min, max) => Number.isFinite(n) && n >= min && n <= max;
export function referencesOf(value, currentId) {
  const refs = new Map();
  for (const ref of Array.isArray(value) ? value : []) {
    if (
      !ref ||
      typeof ref.holeId !== "string" ||
      ref.holeId === currentId ||
      !/^[a-z0-9][a-z0-9_.-]{0,199}$/i.test(ref.holeId) ||
      typeof ref.nodeId !== "string" ||
      !ref.nodeId.trim() ||
      ref.nodeId.length > 256 ||
      !bounded(ref.x, -1e6, 1e6) ||
      !bounded(ref.y, -1e6, 1e6) ||
      !bounded(ref.w, 240, 6000) ||
      !bounded(ref.h, 160, 6000)
    )
      continue;
    const { holeId, nodeId, x, y, w, h } = ref;
    refs.set(refKey(ref), { holeId, nodeId, x, y, w, h, font: bounded(ref.font, 0.7, 2.4) ? ref.font : 1 });
    if (refs.size >= MAX_REFS) break;
  }
  return refs;
}

// Candidates are captured at pointer-down. Work in world coordinates, but
// keep the capture distance independent of the current camera scale.
export function snapRect(rect, targets, scale, resizing = false) {
  const reach = 8 / scale;
  function axis(pos, size, other, length) {
    const start = rect[pos],
      extent = rect[size];
    let best = null;
    function consider(target, edge, at, gap = false) {
      const delta = at - edge;
      if (Math.abs(delta) > reach || (resizing && extent + delta < (size === "w" ? 240 : 160))) return;
      if (
        best &&
        (Math.abs(delta) > Math.abs(best.delta) || (Math.abs(delta) === Math.abs(best.delta) && (!best.gap || gap)))
      )
        return;
      const from = Math.min(rect[other], target[other]);
      best = { delta, at, from, to: Math.max(rect[other] + rect[length], target[other] + target[length]), gap };
    }
    for (const target of targets) {
      const low = target[pos],
        high = low + target[size];
      if (
        rect[other] > target[other] + target[length] + 120 / scale ||
        target[other] > rect[other] + rect[length] + 120 / scale
      )
        continue;
      if (!resizing) {
        consider(target, start, low);
        consider(target, start + extent / 2, low + target[size] / 2);
        consider(target, start, high + 16, true);
      }
      consider(target, start + extent, high);
      consider(target, start + extent, low - 16, true);
    }
    return best;
  }
  const vertical = axis("x", "w", "y", "h"),
    horizontal = axis("y", "h", "x", "w");
  const dx = vertical?.delta || 0,
    dy = horizontal?.delta || 0;
  return { vertical, horizontal, dx, dy };
}

export function beside(anchor, obstacles, size) {
  const x = anchor.x + anchor.w + 16;
  let y = anchor.y;
  const occupied = obstacles.filter((b) => b.x < x + size.w + 16 && b.x + b.w + 16 > x).sort((a, b) => a.y - b.y);
  for (const box of occupied) {
    if (box.y >= y + size.h + 16) break;
    if (box.y + box.h + 16 > y) y = box.y + box.h + 16;
  }
  return { x, y };
}

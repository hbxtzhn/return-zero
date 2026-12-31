import { isDockedNote, isNoteNode } from "../../core/hole/ask.js";
import { nodeOrder, TREE_PARENT_GAP, TREE_STACK_GAP } from "../../core/layout.js";
import { currentNodeId, nodes, rootId, view } from "../core.js";
import { animateView, cancelViewAnimation, screenToWorld, visibleCanvasRect } from "./camera.js";
import { effH, rebuildEdges } from "./edges.js";
import { clearCollapseStack, collapseStackPositions, setCollapseStackPositions } from "./fold.js";
import { layoutNode } from "./gestures.js";
import { placedChildren } from "./menu.js";
import { r } from "./runtime.js";
import { isSelectionBranch } from "./shared.js";

export function cardBox(node) {
  return { ...node.position, w: node.size.w, h: node.status === "pending" ? node.size.h : effH(node) };
}

export function obstacles(excluded, references = true) {
  const boxes = Object.values(nodes)
    .filter((n) => !n._pendingDelete && !isDockedNote(n) && !excluded.has(n))
    .map(cardBox);
  if (references) boxes.push(...(r.lifecycle.hooks.related?.references?.bounds() || []));
  return boxes;
}

// Each intersecting column rules out an interval of possible top edges.
// Search both ends, so a gap above the source is as usable as one below.
export function freeTop(x, y, w, h, boxes) {
  const gap = TREE_STACK_GAP;
  let low = y,
    high = y;
  const column = boxes.filter((b) => b.x < x + w + gap && x < b.x + b.w + gap);
  for (const b of column.sort((a, b) => a.y - b.y)) {
    if (high + h + gap > b.y && high < b.y + b.h + gap) high = b.y + b.h + gap;
  }
  for (const b of column.sort((a, b) => b.y + b.h - a.y - a.h)) {
    if (low + h + gap > b.y && low < b.y + b.h + gap) low = b.y - h - gap;
  }
  return y - low < high - y ? low : high;
}

// Measure whole subtrees before assigning coordinates. At the document root
// the shorter side wins when one side would otherwise form a long column.
function measure(node, side, tree) {
  const box = cardBox(node);
  tree.set(node, box);
  const lanes = [[], [], []];
  const heights = [0, 0, 0];
  for (const child of placedChildren(node.id)
    .filter((n) => !n._pendingDelete && !n._ephemeral)
    .sort(nodeOrder)) {
    let direction = side;
    if (!direction) {
      if (isNoteNode(child) && !placedChildren(child.id).length) direction = 0;
      else if (heights[0] === heights[2]) direction = isSelectionBranch(child) ? 1 : -1;
      else direction = heights[0] < heights[2] ? -1 : 1;
    }
    const index = direction + 1;
    const branch = measure(child, direction, tree);
    lanes[index].push(branch);
    heights[index] += branch.height + TREE_STACK_GAP;
  }
  const height = Math.max(box.h + heights[1], heights[0] - TREE_STACK_GAP, heights[2] - TREE_STACK_GAP);
  const width = lanes[1].reduce((w, child) => Math.max(w, child.box.w), box.w);
  return { box, height, lanes, heights, width };
}

function place(branch, x, top) {
  const { box, height, lanes, heights, width } = branch;
  const inset = (width - box.w) / 2;
  box.x = x;
  box.y = top + (height - box.h - heights[1]) / 2;
  lanes.forEach((lane, i) => {
    let y = i === 1 ? box.y + box.h + TREE_STACK_GAP : top + (height - heights[i] + TREE_STACK_GAP) / 2;
    for (const child of lane) {
      const next =
        i === 1
          ? (box.w - child.box.w) / 2
          : i
            ? box.w + inset + TREE_PARENT_GAP
            : -child.box.w - inset - TREE_PARENT_GAP;
      place(child, x + next, y);
      y += child.height + TREE_STACK_GAP;
    }
  });
}

function focusCard(tree) {
  const v = visibleCanvasRect();
  const center = screenToWorld(v.left + v.width / 2, v.top + v.height / 2);
  let best = Infinity,
    focus;
  for (const [node, box] of tree) {
    const dx = Math.max(0, Math.abs(node.position.x + box.w / 2 - center.x) - box.w / 2);
    const dy = Math.max(0, Math.abs(node.position.y + box.h / 2 - center.y) - box.h / 2);
    if (node.id === currentNodeId && dx * view.scale < v.width / 2 && dy * view.scale < v.height / 2) return node;
    const distance = dx * dx + dy * dy;
    if (distance < best) {
      best = distance;
      focus = node;
    }
  }
  return focus;
}

export function tidy(_source, branchRoot = null) {
  const root = branchRoot || nodes[rootId];
  if (!root || r.activePointerGestures.size) return;
  cancelViewAnimation();
  const camera = { ...view };
  const tree = new Map();
  const parent = nodes[root.parent_id];
  const branch = measure(root, parent ? (root.position.x < parent.position.x ? -1 : 1) : 0, tree);
  place(branch, 0, 0);
  const anchor = branchRoot || focusCard(tree);
  const dx = anchor.position.x - tree.get(anchor).x,
    dy = anchor.position.y - tree.get(anchor).y;
  const fixed = obstacles(tree, !!branchRoot);
  const before = new Map();
  const placed = [];
  // Keep other branches, independent notes and the reading anchor fixed.
  for (const [node, box] of tree) {
    box.x += dx;
    box.y += dy;
    if (node !== anchor && fixed.length) {
      box.y = freeTop(box.x, box.y, box.w, box.h, fixed.concat(placed, [cardBox(anchor)]));
    }
    placed.push(box);
    before.set(node, { ...node.position, stack: collapseStackPositions(node) });
  }
  function apply(positions) {
    const moved = [];
    for (const [node, point] of positions) {
      if (nodes[node.id] !== node || node._pendingDelete) continue;
      if (point.stack) setCollapseStackPositions(node, point.stack);
      else clearCollapseStack(node);
      node.position.x = point.x;
      node.position.y = point.y;
      layoutNode(node);
      moved.push(node);
    }
    r.lifecycle.hooks.persistNodesBulk(moved);
    rebuildEdges();
  }
  apply(tree);
  const restoreRefs = !branchRoot && r.lifecycle.hooks.related?.references?.tidy();
  r.lifecycle.hooks.offerLayoutUndo(branchRoot ? "Branch arranged" : "Canvas arranged", () => {
    apply(before);
    if (restoreRefs) restoreRefs();
    animateView(camera.x, camera.y, camera.scale);
  });
}

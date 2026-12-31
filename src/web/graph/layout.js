/*
 * Knowledge-graph layout. Pure and deterministic: the same documents, tags,
 * and cards always land in the same places, so the map can be learned. Every
 * random choice comes from a PRNG seeded by a stable id; nothing reads the
 * clock or Math.random.
 *
 * Two levels keep the cost bounded on a large library:
 *  1. each document's cards settle around their own root (local, O(k²));
 *  2. tag hubs and whole documents (as discs) settle together (O(n²) over
 *     documents, never over cards).
 */

const CARD_W = 22, CARD_H = 17, DEEP_W = 18, DEEP_H = 14;
const PLATE_H = 24, HUB_H = 24;

/** @param {string} text */
export function hashSeed(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** @param {number} seed */
export function mulberry(seed) {
  let s = seed | 0;
  return function () {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Rough advance widths, close enough to size labels before they are drawn. @param {string} text @param {number} cjk @param {number} latin */
export function textWidth(text, cjk, latin) {
  let width = 0;
  for (const ch of String(text)) width += ch.charCodeAt(0) > 255 ? cjk : ch === " " ? latin / 2 : latin;
  return width;
}

/**
 * @typedef {{ id: string, parent_id: string | null, title: string, preview?: string, note: boolean, links?: import("../../core/hole/relations.js").Relation[] }} GraphCardInput
 * @typedef {{ hole_id: string, title: string, root_id: string, tags: string[], cards: GraphCardInput[] }} GraphDocInput
 */

/** @param {string} label */
function plateWidth(label) {
  return Math.min(220, textWidth(label, 11, 6.2) + 18);
}

/** @param {string} name */
function hubWidth(name) {
  return textWidth(name, 14.6, 8) + 22;
}

/**
 * @param {GraphDocInput[]} inputDocs
 */
export function layoutGraph(inputDocs) {
  const docs = [...inputDocs].sort((a, b) => (a.hole_id < b.hole_id ? -1 : a.hole_id > b.hole_id ? 1 : 0));
  const tagCounts = new Map();
  for (const doc of docs) for (const tag of doc.tags) tagCounts.set(tag, (tagCounts.get(tag) || 0) + 1);
  const tagNames = [...tagCounts.keys()].sort((a, b) => tagCounts.get(b) - tagCounts.get(a) || (a < b ? -1 : a > b ? 1 : 0));

  /** @type {any[]} */
  const hubs = tagNames.map((name, index) => {
    const angle = (index / Math.max(1, tagNames.length)) * Math.PI * 2 - Math.PI / 2;
    const ring = 60 + tagNames.length * 34;
    return {
      kind: "hub", name, w: hubWidth(name), h: HUB_H, r: hubWidth(name) / 2 + 10,
      x: Math.cos(angle) * ring, y: Math.sin(angle) * ring * 0.8, fx: 0, fy: 0, q: 11,
    };
  });
  const hubByName = new Map(hubs.map((hub) => [hub.name, hub]));

  /** @type {any[]} */
  const clusters = docs.map((doc) => layoutDocument(doc));
  const untagged = clusters.filter((cluster) => !cluster.doc.tags.length);
  const outer = 140 + tagNames.length * 46 + Math.sqrt(clusters.length) * 40;
  clusters.forEach((cluster) => {
    const rand = mulberry(hashSeed(cluster.doc.hole_id) ^ 0x9e3779b9);
    const mine = cluster.doc.tags.map((tag) => hubByName.get(tag)).filter(Boolean);
    if (mine.length) {
      const home = mine.reduce((acc, hub) => ({ x: acc.x + hub.x / mine.length, y: acc.y + hub.y / mine.length }), { x: 0, y: 0 });
      const angle = rand() * Math.PI * 2, spread = mine.length === 1 ? 85 : 20;
      cluster.x = home.x + Math.cos(angle) * spread;
      cluster.y = home.y + Math.sin(angle) * spread;
      cluster.hubs = mine;
    } else {
      const index = untagged.indexOf(cluster);
      const angle = (index / Math.max(1, untagged.length)) * Math.PI * 2 + Math.PI * 0.75;
      cluster.anchor = { x: Math.cos(angle) * outer, y: Math.sin(angle) * outer * 0.75 };
      cluster.x = cluster.anchor.x;
      cluster.y = cluster.anchor.y;
      cluster.hubs = [];
    }
    cluster.fx = 0;
    cluster.fy = 0;
    cluster.q = 8 + Math.sqrt(cluster.members.length) * 2;
  });

  const bodies = [...hubs, ...clusters];
  // Keep the pair loop monomorphic even though tag hubs and document
  // clusters have different shapes. Preserve pair order and float precision.
  const n = bodies.length;
  const x = new Float64Array(n), y = new Float64Array(n);
  const fx = new Float64Array(n), fy = new Float64Array(n);
  const radius = Float64Array.from(bodies, b => b.r);
  const charge = Float64Array.from(bodies, b => b.q);
  const steps = 360;
  for (let step = 0; step < steps; step++) {
    const alpha = 1 - step / steps;
    for (let i = 0; i < n; i++) {
      x[i] = bodies[i].x; y[i] = bodies[i].y;
      fx[i] = fy[i] = 0;
    }
    for (let i = 0; i < n; i++) {
      let ax = fx[i], ay = fy[i];
      const xi = x[i], yi = y[i], ri = radius[i], qi = 92 * charge[i];
      for (let j = i + 1; j < n; j++) {
        const dx = x[j] - xi, dy = (y[j] - yi) * 1.25;
        const d2 = Math.max(dx * dx + dy * dy, 9), d = Math.sqrt(d2);
        let push = (qi * charge[j]) / d2;
        const gap = ri + radius[j] + 18 - d;
        if (gap > 0) push += gap * 0.6;
        const px = (dx / d) * push, py = (dy / d) * push;
        ax -= px; ay -= py;
        fx[j] += px; fy[j] += py;
      }
      bodies[i].fx = ax; bodies[i].fy = ay;
    }
    for (const cluster of clusters) {
      const len = cluster.r + (cluster.hubs.length === 1 ? 60 : 80);
      for (const hub of cluster.hubs) {
        const dx = cluster.x - hub.x, dy = cluster.y - hub.y, d = Math.sqrt(dx * dx + dy * dy) || 1;
        const pull = (d - len) * 0.05;
        hub.fx += (dx / d) * pull; hub.fy += (dy / d) * pull;
        cluster.fx -= (dx / d) * pull; cluster.fy -= (dy / d) * pull;
      }
      if (cluster.anchor) {
        cluster.fx += (cluster.anchor.x - cluster.x) * 0.04;
        cluster.fy += (cluster.anchor.y - cluster.y) * 0.04;
      }
    }
    for (const body of bodies) {
      body.fx -= body.x * 0.004;
      body.fy -= body.y * 0.004;
      const mag = Math.sqrt(body.fx * body.fx + body.fy * body.fy) || 1;
      const cap = Math.min(mag, 9) * alpha;
      body.x += (body.fx / mag) * cap;
      body.y += (body.fy / mag) * cap;
    }
  }
  // Discs never overlap once settled: hubs move less than documents.
  for (let pass = 0; pass < 60; pass++) {
    let moved = false;
    for (let i = 0; i < bodies.length; i++) {
      for (let j = i + 1; j < bodies.length; j++) {
        const a = bodies[i], b = bodies[j];
        const dx = b.x - a.x, dy = b.y - a.y;
        const min = a.r + b.r + 8;
        if (Math.abs(dx) >= min || Math.abs(dy) >= min) continue;
        const d = Math.sqrt(dx * dx + dy * dy) || 0.01;
        const overlap = min - d;
        if (overlap <= 0) continue;
        moved = true;
        const wa = a.kind === "hub" ? 0.2 : 0.5, wb = b.kind === "hub" ? 0.2 : 0.5, sum = wa + wb;
        a.x -= (dx / d) * overlap * (wa / sum); a.y -= (dy / d) * overlap * (wa / sum);
        b.x += (dx / d) * overlap * (wb / sum); b.y += (dy / d) * overlap * (wb / sum);
      }
    }
    if (!moved) break;
  }

  /** @type {any[]} */
  const cards = [];
  /** @type {any[]} */
  const branchEdges = [];
  /** @type {any[]} */
  const tagEdges = [];
  for (const cluster of clusters) {
    for (const member of cluster.members) {
      member.x = round(cluster.x + member.lx);
      member.y = round(cluster.y + member.ly);
      cards.push(member);
      if (member.parent) branchEdges.push({ from: member.parent, to: member, bend: cluster.bend });
    }
    for (const hub of cluster.hubs) tagEdges.push({ from: hub, to: cluster.root });
  }
  for (const hub of hubs) { hub.x = round(hub.x); hub.y = round(hub.y); }
  const bounds = boundsOf([...hubs, ...cards]);
  return { hubs, cards, branchEdges, tagEdges, docs: clusters.map((cluster) => cluster.root), bounds };
}

/** @param {GraphDocInput} doc */
function layoutDocument(doc) {
  const rand = mulberry(hashSeed(doc.hole_id));
  const byId = new Map(doc.cards.map((card) => [card.id, card]));
  const label = doc.title || "Untitled";
  const root = {
    kind: "root", id: doc.root_id, holeId: doc.hole_id, title: label, preview: byId.get(doc.root_id)?.preview, depth: 0, parent: null, kids: 0,
    w: plateWidth(label), h: PLATE_H, lx: 0, ly: 0, q: 8, note: false,
  };
  /** @type {any[]} */
  const members = [root];
  const placed = new Map([[doc.root_id, root]]);
  // Children in a stable order: by id within each parent, parents before kids.
  const pending = doc.cards.filter((card) => card.id !== doc.root_id).sort((a, b) => (a.id < b.id ? -1 : 1));
  let progress = true;
  while (pending.length && progress) {
    progress = false;
    for (let i = 0; i < pending.length; i++) {
      const card = pending[i];
      const parentId = card.parent_id && byId.has(card.parent_id) ? card.parent_id : doc.root_id;
      const parent = placed.get(parentId);
      if (!parent) continue;
      const depth = parent.depth + 1;
      const angle = rand() * Math.PI * 2;
      const member = {
        kind: "card", id: card.id, holeId: doc.hole_id, title: card.title || "Untitled", preview: card.preview, depth, parent, kids: 0,
        note: !!card.note, w: depth === 1 ? CARD_W : DEEP_W, h: depth === 1 ? CARD_H : DEEP_H,
        lx: parent.lx + Math.cos(angle) * 30, ly: parent.ly + Math.sin(angle) * 30, q: 2,
      };
      parent.kids++;
      members.push(member);
      placed.set(card.id, member);
      pending.splice(i, 1);
      i--;
      progress = true;
    }
  }
  const steps = members.length > 1 ? 220 : 0;
  for (let step = 0; step < steps; step++) {
    const alpha = 1 - step / steps;
    for (const m of members) { m.fx = 0; m.fy = 0; }
    for (let i = 0; i < members.length; i++) {
      for (let j = i + 1; j < members.length; j++) {
        const a = members[i], b = members[j];
        const dx = b.lx - a.lx, dy = (b.ly - a.ly) * 1.25, d2 = Math.max(dx * dx + dy * dy, 9), d = Math.sqrt(d2);
        const push = (92 * a.q * b.q) / d2;
        a.fx -= (dx / d) * push; a.fy -= (dy / d) * push;
        b.fx += (dx / d) * push; b.fy += (dy / d) * push;
      }
    }
    for (const m of members) {
      if (!m.parent) continue;
      const p = m.parent, dx = m.lx - p.lx, dy = m.ly - p.ly, d = Math.sqrt(dx * dx + dy * dy) || 1;
      const pull = (d - (p.depth === 0 ? 46 : 30)) * 0.3;
      m.fx -= (dx / d) * pull; m.fy -= (dy / d) * pull;
      if (p.depth) { p.fx += (dx / d) * pull; p.fy += (dy / d) * pull; }
    }
    for (const m of members) {
      if (!m.parent) continue; // the plate is the cluster's origin
      const mag = Math.sqrt(m.fx * m.fx + m.fy * m.fy) || 1, cap = Math.min(mag, 7) * alpha;
      m.lx += (m.fx / mag) * cap;
      m.ly += (m.fy / mag) * cap;
    }
  }
  for (let pass = 0; pass < 60; pass++) {
    let moved = false;
    for (let i = 0; i < members.length; i++) {
      for (let j = i + 1; j < members.length; j++) {
        const a = members[i], b = members[j], gap = 5;
        const ox = (a.w + b.w) / 2 + gap - Math.abs(b.lx - a.lx), oy = (a.h + b.h) / 2 + gap - Math.abs(b.ly - a.ly);
        if (ox <= 0 || oy <= 0) continue;
        moved = true;
        const wa = a.parent ? 0.5 : 0, wb = b.parent ? 0.5 : 0, sum = wa + wb || 1;
        if (ox < oy) {
          const sx = b.lx >= a.lx ? 1 : -1;
          a.lx -= (sx * ox * wa) / sum; b.lx += (sx * ox * wb) / sum;
        } else {
          const sy = b.ly >= a.ly ? 1 : -1;
          a.ly -= (sy * oy * wa) / sum; b.ly += (sy * oy * wb) / sum;
        }
      }
    }
    if (!moved) break;
  }
  let radius = root.w / 2;
  for (const m of members) radius = Math.max(radius, Math.hypot(m.lx, m.ly) + Math.max(m.w, m.h) / 2);
  return { doc, root, members, r: radius + 6, bend: hashSeed(doc.hole_id) % 2 ? 0.14 : -0.14, x: 0, y: 0 };
}

/** @param {any[]} items */
function boundsOf(items) {
  if (!items.length) return { minX: -100, minY: -100, maxX: 100, maxY: 100 };
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const item of items) {
    minX = Math.min(minX, item.x - item.w / 2);
    minY = Math.min(minY, item.y - item.h / 2);
    maxX = Math.max(maxX, item.x + item.w / 2);
    maxY = Math.max(maxY, item.y + item.h / 2);
  }
  return { minX, minY, maxX, maxY };
}

/** @param {number} value */
function round(value) {
  return Math.round(value * 10) / 10;
}

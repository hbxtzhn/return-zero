import { normalizeBlockIds } from "../core/blocks.js";
import { BRANCH_SELECTION, isNoteNode, isReactionNote } from "../core/hole/ask.js";
import { createPendingBranchNode, makeNode } from "../core/hole/node.js";
import { reanchorChildren } from "../core/hole/reanchor.js";
import { createHoleState, holeStateToHole, reduceHoleEvent } from "../core/hole/reduce.js";
import { normalizeTags, TAGS_NAMESPACE, tagsOfHole } from "../core/hole/tags.js";
import { DEFAULT_ROOT, placeChild } from "../core/layout.js";
import { renderMarkdownToHtml } from "../core/markdown.js";
import { randomId } from "../core/utils.js";
import { createWhimsicalHoleId, isValidHoleId, pathnameForHole } from "../web/hole-id.js";

/*
 * A small doorway for the owner's agents: create a topic, find cards, read,
 * change, delete, and bring an earlier version back. Agents read untrusted
 * pages, so every change keeps the document as it was first.
 * The caller has already been authorized. Nothing here calls a model.
 */

export const TO_LEARN_TAG = "待学习";
export const MAX_MARKDOWN_CHARS = 200_000;

export class AgentApiError extends Error {
  /** @param {string} code @param {boolean} [relay] Another reader may be tried for this page. */
  constructor(code, relay = false) {
    super(code);
    this.code = code;
    this.relay = relay;
  }
}

/**
 * @typedef {{ title: string, version: string }} Seen
 * @typedef {{ question: string, markdown: string, parent_id?: string, parent_title?: string }} Card
 * @typedef {import("./source-article.js").SourceArticle} SourceArticle
 * @typedef {{ id: string, tags?: string[] } & (
 *   { title: string, markdown: string } |
 *   { title?: string, read: () => Promise<SourceArticle>, signal: AbortSignal, onRecordError: (error: unknown) => void }
 * )} Topic
 */

/**
 * @param {{
 *   storage: any,
 *   queueHole: <T>(holeId: string, task: () => Promise<T>) => Promise<T>,
 *   nextRevision: (current: string, at: number) => string,
 *   now?: () => number,
 * }} options
 */
export function createAgentApi({ storage, queueHole, nextRevision, now = Date.now }) {
  /** Topics are created one at a time, so a repeated request cannot race itself. @type {Promise<unknown>} */
  let creating = Promise.resolve();

  /** A deleted document keeps its own versions and files. Use the next id for a fresh copy. @param {string} id */
  async function topicSlot(id) {
    /** @type {string[]} */
    const created = await storage.readAgentTopics();
    for (let turn = 0; ; turn += 1) {
      const holeId = await holeIdForTopic(turn ? `${id}#${turn}` : id);
      const existing = await storage.loadHole(holeId);
      if (existing || !created.includes(holeId)) return { created, existing, holeId };
    }
  }

  /** @param {Topic} input */
  async function createTopic(input) {
    // Slow downloads stay outside the queue. Check for duplicates again before saving.
    const source = "read" in input && !(await topicSlot(input.id)).existing ? await input.read() : null;
    const run = creating.then(async () => {
      const { created, existing, holeId } = await topicSlot(input.id);
      if (!existing && "read" in input && input.signal.aborted) throw new AgentApiError("cancelled");
      const hole = existing || buildTopic(holeId, input, source, new Date(now()).toISOString());
      if (!existing) await saveTopic(hole, source?.ingestId);
      if (!created.includes(holeId)) {
        try {
          await storage.writeAgentTopics([...created, holeId]);
        } catch (error) {
          if (!("onRecordError" in input)) throw error;
          input.onRecordError(error);
        }
      }
      return { ...outline(hole), ...textSummary(hole), duplicate: !!existing };
    });
    creating = run.catch(() => {});
    try {
      return await run;
    } finally {
      if (source?.ingestId) await storage.discardStaging(source.ingestId).catch(() => {});
    }
  }

  /** With its images, or not at all. @param {any} hole @param {string} [ingestId] */
  async function saveTopic(hole, ingestId) {
    await storage.saveHole(hole);
    if (!ingestId) return;
    try {
      await storage.adoptStagedAssets(hole.hole_id, ingestId);
    } catch (error) {
      await storage.deleteHole(hole.hole_id);
      throw error;
    }
  }

  /** Newest cards first. @param {{query?: string, from?: string, to?: string}} params @param {number} offset @param {number} limit */
  async function findCards(params, offset, limit) {
    const from = params.from ? Date.parse(params.from) : null;
    const to = params.to ? Date.parse(params.to) : null;
    const words = fold(params.query).split(/\s+/).filter(Boolean);
    const found = [];
    for (const summary of await storage.listHoles()) {
      const hole = await storage.loadHole(summary.hole_id).catch(() => null);
      if (!hole) continue;
      const tags = tagsOfHole(hole);
      for (const node of hole.nodes) {
        if (isReactionNote(node)) continue;
        const at = Date.parse(node.created_at ?? "");
        // A card without a creation time is searchable, but never dated.
        if ((from !== null || to !== null) && !Number.isFinite(at)) continue;
        if ((from !== null && at < from) || (to !== null && at >= to)) continue;
        const text = fold([node.title, questionOf(node), node.origin?.selected_text, node.markdown, ...(node.id === hole.root_id ? tags : [])].filter(Boolean).join("\n"));
        if (!words.every((word) => text.includes(word))) continue;
        found.push({ at: Number.isFinite(at) ? at : 0, hole, tags, node });
      }
    }
    found.sort((a, b) => b.at - a.at || String(a.node.id).localeCompare(String(b.node.id)));
    return {
      total: found.length,
      items: found.slice(offset, offset + limit).map(({ hole, tags, node }) => ({
        document_id: hole.hole_id,
        document_title: hole.title,
        tags,
        ...cardFields(hole, node),
        snippet: snippet(node.markdown, words),
      })),
    };
  }

  /** Without a card id: the outline. With one: that card's full text. @param {string} holeId @param {string} [cardId] */
  async function read(holeId, cardId) {
    const hole = await storage.loadHole(holeId);
    if (!hole) throw new AgentApiError("not_found");
    if (cardId === undefined) return { ...outline(hole), version: await versionOf(hole) };
    const node = hole.nodes.find((/** @type {any} */ item) => item.id === cardId);
    if (!node) throw new AgentApiError("not_found");
    return {
      document_id: hole.hole_id,
      document_title: hole.title,
      ...cardFields(hole, node),
      selected_text: node.origin?.selected_text || null,
      version: await versionOf(hole, cardId),
      markdown: node.markdown,
    };
  }

  /**
   * Keep the previous version, and only change what the owner was shown.
   * @param {string} holeId @param {(state: any) => any} edit @param {Seen} seen @param {string} [cardId]
   */
  function change(holeId, edit, seen, cardId = undefined) {
    return queueHole(holeId, async () => {
      const hole = await storage.loadHole(holeId);
      if (!hole) throw new AgentApiError("not_found");
      await assertSeen(hole, seen, cardId);
      const next = holeStateToHole(edit(createHoleState(hole)));
      await storage.backupHole(hole);
      await storage.saveHole(next, { updatedAt: nextRevision(String(hole.updated_at ?? ""), now()) });
      return outline(next);
    });
  }

  /** @param {string} holeId @param {{title?: string, tags?: string[]}} fields @param {Seen} seen */
  function changeDocument(holeId, { title, tags }, seen) {
    return change(holeId, (state) => {
      let next = title === undefined ? state : rename(state, state.root_id, title);
      if (tags !== undefined) next = apply(next, { type: "node_extensions_patch", node_id: state.root_id, namespace: TAGS_NAMESPACE, value: normalizeTags(tags) });
      return next;
    }, seen);
  }

  /** A question and its answer, beside the parent card. @param {string} holeId @param {Card} input @param {Seen} seen */
  function addCard(holeId, input, seen) {
    return change(holeId, (state) => {
      const parent = cardOf(state, input.parent_id ?? state.root_id);
      if (input.parent_title !== undefined && !sameTitle(parent.title, input.parent_title)) throw changed();
      const size = parent.size || (parent.id === state.root_id ? DEFAULT_ROOT : null);
      const position = placeChild({ ...parent, size }, BRANCH_SELECTION, { childrenOf: (id) => childrenOf(state, id) });
      const node = buildCard(input, parent, position, new Date(now()).toISOString());
      return { ...state, nodes: new Map(state.nodes).set(node.id, node) };
    }, seen);
  }

  /** @param {string} holeId @param {string} cardId @param {{ title?: string, markdown?: string }} fields @param {Seen} seen */
  async function changeCard(holeId, cardId, { title, markdown }, seen) {
    let marksRemoved = 0;
    const result = await change(holeId, (state) => {
      const node = cardOf(state, cardId);
      let next = state;
      if (markdown !== undefined) {
        if (node.source || node.extensions?.pdf) throw new AgentApiError("pdf_text");
        if (node.status === "pending") next = apply(next, { type: "node_answered", node_id: cardId, markdown });
        else if (isNoteNode(node)) next = apply(next, { type: "node_update", node_id: cardId, markdown });
        else {
          const anchors = moveMarks(node.markdown, markdown, childrenOf(state, cardId));
          marksRemoved = Object.values(anchors).filter((anchor) => anchor === null).length;
          next = apply(next, { type: "node_markdown", node_id: cardId, markdown, anchors });
        }
      }
      return title === undefined ? next : rename(next, cardId, title);
    }, seen, cardId);
    return { ...result, marks_removed: marksRemoved };
  }

  /** The card and everything under it. @param {string} holeId @param {string} cardId @param {Seen} seen */
  function deleteCard(holeId, cardId, seen) {
    return change(holeId, (state) => {
      if (cardId === state.root_id) throw new AgentApiError("first_card");
      return apply(state, { type: "delete_node", node_id: cardId });
    }, seen, cardId);
  }

  /** @param {string} holeId @param {Seen} seen */
  function deleteDocument(holeId, seen) {
    return queueHole(holeId, async () => {
      const hole = await storage.loadHole(holeId);
      if (!hole) throw new AgentApiError("not_found");
      await assertSeen(hole, seen);
      await storage.backupHole(hole);
      await storage.deleteHole(holeId);
    });
  }

  /** Earlier versions with titles, and what is there now. @param {string} holeId @param {number} offset @param {number} limit */
  async function history(holeId, offset, limit) {
    const current = await storage.loadHole(holeId);
    /** @type {string[]} */
    const times = await storage.listBackups(holeId);
    if (!current && !times.length) throw new AgentApiError("not_found");
    const items = [];
    for (const savedAt of times.slice(offset, offset + limit)) {
      const hole = await storage.loadBackup(holeId, Date.parse(savedAt));
      if (hole) items.push({ saved_at: savedAt, title: hole.title, cards: hole.nodes.length });
    }
    return {
      document_id: holeId,
      current: current ? { title: current.title, version: await versionOf(current) } : null,
      total: times.length,
      items,
    };
  }

  /** A deleted document has no current version. @param {string} holeId @param {string} savedAt @param {{title: string, version: string | null}} seen */
  function restore(holeId, savedAt, seen) {
    return queueHole(holeId, async () => {
      const hole = await storage.loadBackup(holeId, Date.parse(savedAt));
      if (!hole) throw new AgentApiError("not_found");
      const current = await storage.loadHole(holeId);
      if (!sameTitle(hole.title, seen.title) || (current ? await versionOf(current) : null) !== seen.version) throw changed();
      if (current) await storage.backupHole(current);
      await storage.restoreBackupAssets(holeId);
      await storage.saveHole(hole, { updatedAt: nextRevision(String((current || hole).updated_at ?? ""), now()) });
      return outline(hole);
    });
  }

  return { createTopic, findCards, read, changeDocument, addCard, changeCard, deleteCard, deleteDocument, history, restore };
}

/**
 * Names the content an agent was shown: the whole document, or one card with
 * everything under it. Opening, moving or resizing a card leaves it the same.
 * @param {any} hole @param {string} [cardId]
 */
async function versionOf(hole, cardId) {
  const nodes = cardId === undefined ? hole.nodes : branchOf(hole.nodes, cardId);
  const shown = nodes.map((/** @type {any} */ node) => JSON.stringify([
    node.id, node.parent_id ?? null, node.title, node.status, node.markdown, questionOf(node), node.origin?.selected_text || "",
  ])).sort();
  return (await hashOf(JSON.stringify([cardId ?? [hole.title, tagsOfHole(hole)], shown]))).slice(0, 16);
}

/** @param {any[]} nodes @param {string} cardId */
function branchOf(nodes, cardId) {
  const ids = new Set([cardId]);
  for (let size = 0; size !== ids.size;) {
    size = ids.size;
    for (const node of nodes) if (ids.has(node.parent_id)) ids.add(node.id);
  }
  return nodes.filter((node) => ids.has(node.id));
}

/** @param {any} hole @param {Seen} seen @param {string} [cardId] */
async function assertSeen(hole, seen, cardId) {
  const target = cardId === undefined ? hole : hole.nodes.find((/** @type {any} */ node) => node.id === cardId);
  if (!target) throw new AgentApiError("not_found");
  if (!sameTitle(target.title, seen.title) || await versionOf(hole, cardId) !== seen.version) throw changed();
}

/** @param {unknown} a @param {unknown} b */
function sameTitle(a, b) {
  return String(a ?? "").trim() === String(b ?? "").trim();
}

function changed() {
  return new AgentApiError("changed");
}

/** @param {string} holeId @param {Topic} input @param {SourceArticle | null} source @param {string} at */
function buildTopic(holeId, input, source, at) {
  // An original can be deleted between the two duplicate checks.
  const content = "markdown" in input ? input : source;
  if (!content) throw changed();
  const title = input.title ?? content.title.slice(0, 200);
  const tags = normalizeTags([TO_LEARN_TAG, ...(input.tags ?? [])]);
  const root = makeNode({
    id: randomId("root"),
    title,
    markdown: normalizeBlockIds(content.markdown).markdown,
    ...(source ? { base_url: source.baseUrl, base_url_source: "explicit" } : {}),
    status: "answered",
    read: true,
    created_at: at,
    view: { autoHeight: true },
    // A goal marks the text as an explanation, not as an original source to cite.
    extensions: { tags, ...(source ? {} : { study: { goal: title } }), agent: { created: true } },
  });
  return { hole_id: holeId, title, root_id: root.id, created_at: at, view_state: null, nodes: [root] };
}

/** Enough to see that the right text arrived whole: its length and opening, without the title, source line and images. @param {any} hole */
function textSummary(hole) {
  const root = hole.nodes.find((/** @type {any} */ node) => node.id === hole.root_id);
  const body = String(root?.markdown || "").replace(/^\s*# .*\n+/, "").replace(/^\*Source: .*\*\n+/, "").replace(/!\[[^\]]*]\([^)]*\)/g, "");
  return { characters: body.trim().length, excerpt: snippet(body, []) };
}

/** @param {Card} input @param {any} parent @param {{ x: number, y: number }} position @param {string} at */
function buildCard(input, parent, position, at) {
  const node = createPendingBranchNode(/** @type {any} */ ({
    node_id: randomId("node"), parent_id: parent.id, question: input.question, position,
  }), parent, { now: at });
  return makeNode({
    ...node,
    extensions: { agent: { created: true } },
    markdown: normalizeBlockIds(input.markdown).markdown,
    status: "answered",
  });
}

/** @param {any} state @param {any} event */
function apply(state, event) {
  return reduceHoleEvent(state, event).state;
}

/** The first card's title is the document's. @param {any} state @param {string} cardId @param {string} title */
function rename(state, cardId, title) {
  const next = apply(state, { type: "node_update", node_id: cardId, title });
  return cardId === state.root_id ? apply(next, { type: "hole_title", title }) : next;
}

/** @param {any} state @param {string} cardId */
function cardOf(state, cardId) {
  const node = state.nodes.get(cardId);
  if (!node) throw new AgentApiError("not_found");
  return node;
}

/** @param {any} state @param {string} cardId @returns {any[]} */
function childrenOf(state, cardId) {
  return [...state.nodes.values()].filter((node) => node.parent_id === cardId);
}

/**
 * Finds each branch's words again after its parent's text changed. Where this
 * text and the page's differ (a diagram, say), the old place does not hold the
 * branch's words; its mark is dropped rather than put on the wrong ones.
 * @param {string} before @param {string} after @param {any[]} children
 */
function moveMarks(before, after, children) {
  const text = renderedText(before);
  const anchors = reanchorChildren(renderedText(after), children);
  for (const child of children) {
    if (!anchors[child.id]) continue;
    const { offset_start: start, offset_end: end } = child.origin.anchor;
    if (squash(text.slice(start, end)) !== squash(child.origin.selected_text)) anchors[child.id] = null;
  }
  return anchors;
}

/** The card's text as the page counts it. @param {string} markdown */
function renderedText(markdown) {
  return renderMarkdownToHtml(markdown).replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;/g, "'").replace(/&amp;/g, "&");
}

/** @param {unknown} value */
function squash(value) {
  return String(value ?? "").replace(/\s+/g, "");
}

/** @param {string} text */
async function digestOf(text) {
  return new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

/** SHA-256 in hex. @param {string} text */
export async function hashOf(text) {
  return [...await digestOf(text)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The same topic id always names the same document. @param {string} id */
async function holeIdForTopic(id) {
  const digest = await digestOf(id);
  return createWhimsicalHoleId({ randomBytes: () => digest });
}

/** @param {any} hole */
function outline(hole) {
  return {
    document_id: hole.hole_id,
    title: hole.title,
    tags: tagsOfHole(hole),
    path: documentPath(hole),
    cards: hole.nodes.filter((/** @type {any} */ node) => !isReactionNote(node))
      .map((/** @type {any} */ node) => ({ ...cardFields(hole, node), parent_id: node.parent_id })),
  };
}

/** @param {any} hole @param {any} node */
function cardFields(hole, node) {
  const question = questionOf(node);
  const path = documentPath(hole);
  return {
    card_id: node.id,
    title: node.title,
    kind: isNoteNode(node) ? "note" : question ? "question" : "document",
    question: question || null,
    by_agent: !!node.extensions?.agent || node.origin?.author === "agent",
    status: node.status,
    created_at: node.created_at,
    // First opened. It does not mean read to the end, or learned.
    seen_at: seenAt(node),
    path: path && `${path}#card=${encodeURIComponent(node.id)}`,
  };
}

/** Old or imported ids may have no address of their own; one must not break a search. @param {any} hole */
function documentPath(hole) {
  return isValidHoleId(hole.hole_id) ? pathnameForHole(hole.hole_id) : null;
}

/** @param {any} node */
function questionOf(node) {
  return String(node.origin?.web_root_question || node.origin?.question || "");
}

/** @param {any} node */
function seenAt(node) {
  const value = node.extensions?.attention?.seen_at;
  const date = value ? new Date(value) : null;
  return date && Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

/** @param {unknown} value */
function fold(value) {
  return String(value ?? "").normalize("NFKC").toLowerCase();
}

/** @param {string} markdown @param {string[]} words */
function snippet(markdown, words) {
  const text = String(markdown || "").replace(/\s+/g, " ").trim();
  const lower = text.toLowerCase();
  const hit = words.map((word) => lower.indexOf(word)).find((at) => at >= 0) ?? 0;
  const start = Math.max(0, hit - 40);
  return text.slice(start, start + 200);
}

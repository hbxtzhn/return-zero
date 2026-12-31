import { holeIdFromPathname, pathnameForHole } from "./hole-id.js";

// Reads may overlap. Only the latest intention may replace a surface, and
// teardown and mounting are serialized so two hosts never share the canvas.
export function createNavigation({ capture, flush, load, mount, home, missing }) {
  let intent = 0, transition = Promise.resolve(), active = null;
  const visits = new Map();
  const key = () => Math.random().toString(36).slice(2);

  function remember() {
    if (!active) return;
    const position = capture();
    if (!position) return;
    // popstate already points at the destination. Keep the outgoing position
    // under its own visit id, even when both visits are to the same article.
    visits.delete(active.visit);
    visits.set(active.visit, position);
    if (visits.size > 64) visits.delete(visits.keys().next().value);
    if (history.state?.visit === active.visit) history.replaceState({ ...active, ...position }, "");
    return position;
  }

  function enqueue(token, run) {
    const current = () => token === intent;
    const next = transition.then(async () => { if (current()) await run(current); });
    transition = next.catch(() => {});
    return next;
  }

  function show(hole, options = {}, token = ++intent) {
    return enqueue(token, async current => {
      const originGraph = remember()?.graph || active?.originGraph;
      const entry = options.replace && history.state?.holeId === hole.hole_id ? history.state : {};
      const state = { ...entry, ...visits.get(entry.visit), visit: entry.visit || key(), holeId: hole.hole_id };
      if (!options.replace && originGraph) state.originGraph = originGraph;
      await mount(hole, options, () => {
        if (!current()) return false;
        active = state;
        history[options.replace ? "replaceState" : "pushState"](state, "", pathnameForHole(hole.hole_id) + location.hash);
        return true;
      });
    });
  }

  function graph(replace = false, token = ++intent) {
    return enqueue(token, async current => {
      remember();
      const state = replace ? history.state || {} : { graph: active?.originGraph };
      await home(() => {
        if (!current()) return false;
        active = { ...state, ...visits.get(state.visit), visit: state.visit || key() };
        history[replace ? "replaceState" : "pushState"](active, "", "/");
        return true;
      });
    });
  }

  async function open(id, options = {}) {
    const token = ++intent;
    const entry = history.state;
    if (await flush() === false) return;
    if (token !== intent) return;
    const hole = await load(id);
    if (token !== intent) return;
    if (!hole) return options.replace ? graph(true, token) : missing();
    if (options.replace && entry?.holeId === id) {
      const view = visits.get(entry.visit)?.view || entry.view;
      if (view) hole.view_state = view;
    }
    await show(hole, options, token);
  }

  async function restore() {
    const id = holeIdFromPathname(location.pathname);
    if (active && active.visit === history.state?.visit && capture()) { intent++; return; }
    remember();
    const previous = active;
    const pending = id ? open(id, { replace: true }) : graph(true);
    const token = intent;
    await pending;
    // Back/forward changes the address before the outgoing save can fail.
    if (token === intent && active === previous && active?.holeId && capture()) {
      history.replaceState(active, "", pathnameForHole(active.holeId));
    }
  }

  function registerGraph() {
    if (!history.state?.visit) history.replaceState({ ...history.state, visit: key() }, "");
    active = history.state;
  }
  // The mounted editor already owns the copy. Keep live inputs and its view.
  function adoptCopy(holeId) {
    intent++;
    active = { ...active, holeId };
    history.replaceState(active, "", pathnameForHole(holeId) + location.hash);
  }
  return { show, open, graph, restore, registerGraph, adoptCopy };
}

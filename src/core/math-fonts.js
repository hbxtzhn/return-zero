// Err on the side of loading early. Parsing markdown here would pull the
// renderer into both the server shell and the initial browser bundle.
/** @param {{ nodes?: Array<{ markdown?: string }> }} hole */
export function mayHaveMath(hole) {
  return hole.nodes?.some(node => /\$|\\[([]/.test(node.markdown || "")) ?? false;
}

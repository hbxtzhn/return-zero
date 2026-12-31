/** @protects Cross-document canvas pointer isolation, placement and scale-independent alignment. */
import assert from "node:assert/strict";
import { beside, MAX_REFS, referencesOf, snapRect } from "../../src/web/related/reference-layout.js";
const root = { x: 0, y: 0, w: 520, h: 420 };
const target = { holeId: "other", nodeId: "branch", ...root, font: 1 };
const parsed = referencesOf(
  [
    null,
    { ...target, holeId: "../bad" },
    { ...target, holeId: "current" },
    { ...target, w: Infinity },
    target,
    { ...target, markdown: "never copy", x: 20 },
  ],
  "current",
);
assert.deepEqual([...parsed.values()], [{ ...target, x: 20 }]);
assert.equal(
  referencesOf(
    Array.from({ length: 80 }, (_, i) => ({ ...target, nodeId: `n${i}` })),
    "current",
  ).size,
  MAX_REFS,
);
assert.deepEqual(beside(root, [root], root), { x: 536, y: 0 });
assert.deepEqual(beside(root, [root, { ...root, x: 536 }], root), { x: 536, y: 436 });
for (const scale of [0.5, 1, 1.5, 2.5]) {
  const moving = { ...root, x: 536 + 7 / scale, y: 6 / scale };
  const hit = snapRect(moving, [root], scale);
  assert.equal(moving.x + hit.dx, 536);
  assert.ok(Math.abs(moving.y + hit.dy) < 1e-8);
  assert.equal(snapRect({ ...moving, x: 536 + 10 / scale }, [root], scale).dx, 0);
  assert.equal(snapRect({ ...moving, y: 2600 }, [root], scale).dx, 0);
  const resize = snapRect({ ...root, x: -536, w: 520 - 4 / scale }, [root], scale, true);
  assert.ok(Math.abs(resize.dx - 4 / scale) < 0.00001);
}

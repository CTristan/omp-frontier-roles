import assert from "node:assert/strict";
import { test } from "node:test";
import { eligibleFrontier, type FrontierPoint } from "../src/frontier.ts";

/** Build an input chart point with an optional speed measurement. */
function point(id: string, x: number, y: number, size?: number): FrontierPoint {
  return { id, label: id, x, y, size };
}

test("filters routes before ranking and retains accepted selectors in route order", () => {
  const blocked = point("blocked", 1, 60);
  const visible = point("visible", 2, 40);
  const routes = new Map([
    [blocked.id, ["blocked:best"]],
    [visible.id, ["allowed:z", "blocked:middle", "allowed:a"]],
  ]);

  assert.deepEqual(
    eligibleFrontier([blocked, visible], routes, (selector) => selector.startsWith("allowed:")),
    [{ point: visible, routes: ["allowed:z", "allowed:a"] }],
  );
});

test("keeps exact ties and cost-intelligence trade-offs in chart order regardless of speed", () => {
  const fast = point("fast", 4, 60, 100);
  const cheaper = point("cheaper", 2, 40);
  const slow = point("slow", 4, 60, 10);
  const routes = new Map([fast, cheaper, slow].map(({ id }) => [id, [id]]));

  assert.deepEqual(eligibleFrontier([fast, cheaper, slow], routes, () => true), [
    { point: fast, routes: [fast.id] },
    { point: cheaper, routes: [cheaper.id] },
    { point: slow, routes: [slow.id] },
  ]);
});

test("drops lower intelligence at equal cost and higher cost at equal intelligence", () => {
  const lower = point("lower", 2, 30, 100);
  const higherCost = point("higher-cost", 3, 40, 100);
  const both = point("both", 3, 30, 100);
  const best = point("best", 2, 40);
  const points = [lower, higherCost, both, best];
  const routes = new Map(points.map(({ id }) => [id, [id]]));

  assert.deepEqual(eligibleFrontier(points, routes, () => true), [
    { point: best, routes: [best.id] },
  ]);
});

test("returns no frontier when every point has missing, empty, or rejected routes", () => {
  const missing = point("missing", 1, 30);
  const empty = point("empty", 2, 40);
  const rejected = point("rejected", 3, 50);
  const routes = new Map([[empty.id, []], [rejected.id, ["blocked:only"]]]);

  assert.deepEqual(eligibleFrontier([missing, empty, rejected], routes, () => false), []);
});

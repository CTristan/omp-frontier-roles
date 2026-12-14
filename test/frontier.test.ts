import assert from "node:assert/strict";
import { test } from "node:test";
import { chooseFrontierRoute, eligibleFrontier, readPreviewPolicy, ROLES, type FrontierCandidate, type FrontierPoint } from "../src/frontier.ts";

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

/** Build the eligible frontier for ranking tests where each point is its own route. */
function frontier(...points: FrontierPoint[]): readonly FrontierCandidate[] {
  return eligibleFrontier(points, new Map(points.map(({ id }) => [id, [id]])), () => true);
}

test("parses independent inclusive limits from the preview environment", () => {
  const policy = readPreviewPolicy({
    OMP_FRONTIER_SMOL_MAX_PRICE: " 2 ",
    OMP_FRONTIER_DEFAULT_MAX_PRICE: "4e0",
    OMP_FRONTIER_SLOW_MAX_PRICE: "3.0",
    OMP_FRONTIER_VISION_MAX_PRICE: "2",
    OMP_FRONTIER_PLAN_MAX_PRICE: "0",
    OMP_FRONTIER_COMMIT_MAX_PRICE: "1",
    OMP_FRONTIER_TINY_MAX_PRICE: "2",
    OMP_FRONTIER_MEMORY_MAX_PRICE: "2",
    OMP_FRONTIER_TASK_MAX_PRICE: "1",
    OMP_FRONTIER_ADVISOR_MAX_PRICE: "3",
    OMP_FRONTIER_WIDGET_MAX_PRICE: "0",
    OMP_FRONTIER_SMOL_MIN_INTELLIGENCE: "50",
  });
  const candidates = frontier(point("cheap", 1, 40, 100), point("boundary", 2, 50, 20), point("smart", 4, 60, 80));
  const picks = ROLES.map((role) => chooseFrontierRoute(role, candidates, policy));
  assert.deepEqual(ROLES.map((role, index) => {
    const pick = picks[index]!;
    return [role, pick.kind === "pick" ? pick.route : pick.kind];
  }), [
    ["default", "smart"], ["smol", "boundary"], ["slow", "boundary"], ["vision", "boundary"],
    ["plan", "empty"], ["commit", "cheap"], ["tiny", "cheap"], ["memory", "boundary"],
    ["task", "cheap"], ["advisor", "boundary"], ["widget", "empty"],
  ]);
  assert.match(picks[0]!.reason, /Higher intelligence than boundary \(60 vs 50\).*price ceiling: 4 USD\/M/);
  assert.match(picks[1]!.reason, /Only qualifying route.*price ceiling: 2 USD\/M.*Intelligence floor: 50/);
  assert.match(picks[4]!.reason, /price ceiling.*0 USD\/M/);
  assert.match(picks[6]!.reason, /Higher throughput than boundary.*price ceiling: 2 USD\/M/);
  assert.match(picks[10]!.reason, /No eligible frontier point meets the blended list price ceiling \(0 USD\/M\)/);
});

test("rejects invalid settings with their key and a way to remove the limit", () => {
  const key = "OMP_FRONTIER_PLAN_MAX_PRICE";
  for (const value of ["", "  ", "-1", "Infinity", "NaN", "1e999", "0x10", "2 USD", "1_000"]) {
    assert.throws(() => readPreviewPolicy({ [key]: value }), /OMP_FRONTIER_PLAN_MAX_PRICE.*finite non-negative.*unset/);
  }
  assert.throws(() => readPreviewPolicy({ OMP_FRONTIER_SMOL_MIN_INTELLIGENCE: "oops" }), /OMP_FRONTIER_SMOL_MIN_INTELLIGENCE/);
});

test("unset limits admit expensive or low-intelligence frontier points", () => {
  const policy = readPreviewPolicy({});
  const candidates = frontier(point("cheapest", 30, 10, 20), point("fastest", 50, 40, 200), point("smartest", 80, 70, 25));
  const picks = ROLES.map((role) => chooseFrontierRoute(role, candidates, policy));
  assert.deepEqual(picks.map((pick) => pick.kind === "pick" ? pick.route : pick.kind),
    ["smartest", "fastest", "smartest", "smartest", "smartest", "smartest", "fastest", "smartest", "smartest", "smartest", "cheapest"]);
  assert.match(picks[0]!.reason, /Higher intelligence than fastest \(70 vs 40\)/);
  assert.match(picks[1]!.reason, /Higher throughput than smartest \(200 tokens\/s vs 25 tokens\/s\)/);
  assert.match(picks[10]!.reason, /Lower blended list price than fastest \(30 vs 50 USD\/M\)/);
});

test("smol and tiny break speed ties on price, not intelligence", () => {
  const candidates = frontier(point("smart", 3, 60, 100), point("cheap", 1, 30, 100));
  for (const role of ["smol", "tiny"] as const) {
    const pick = chooseFrontierRoute(role, candidates, readPreviewPolicy({}));
    assert.equal(pick.kind === "pick" && pick.route, "cheap");
    assert.match(pick.reason, /Lower blended list price than smart \(1 vs 3 USD\/M\)/);
  }
});

test("ranks measured speed ties on equal price and intelligence after discarding dominated points", () => {
  const candidates = frontier(point("a-slower", 2, 50, 20), point("b-faster", 2, 50, 40), point("dominated", 3, 49, 100));
  for (const role of ROLES) {
    const pick = chooseFrontierRoute(role, candidates, readPreviewPolicy({}));
    assert.equal(pick.kind === "pick" && pick.route, "b-faster");
  }
});

test("known speed wins when compared, but unknown speed is not a filter", () => {
  const nullSpeed = { ...point("a-null", 2, 50), size: null };
  const candidates = frontier(nullSpeed, point("b-absent", 2, 50), point("z-known", 2, 50, 1));
  for (const role of ROLES) {
    const pick = chooseFrontierRoute(role, candidates, readPreviewPolicy({}));
    assert.equal(pick.kind === "pick" && pick.route, "z-known");
    assert.match(pick.reason, /Higher throughput than a-null \(1 tokens\/s vs unknown\)/);
  }

  const mixed = frontier(point("fast", 1, 20, 100), point("smart", 2, 50));
  const pick = chooseFrontierRoute("default", mixed, readPreviewPolicy({}));
  assert.equal(pick.kind === "pick" && pick.route, "smart");
  const unknownOnly = chooseFrontierRoute("smol", frontier(nullSpeed), readPreviewPolicy({}));
  assert.equal(unknownOnly.kind === "pick" && unknownOnly.route, "a-null");
});

test("uses a lexical selector tie-break across points and within each point regardless of input order", () => {
  const a = point("first", 2, 50, 40);
  const b = point("second", 2, 50, 40);
  const aRoutes = ["z:last", "b:middle"];
  const bRoutes = ["y:last", "a:first", "0:blocked"];
  const policy = readPreviewPolicy({});
  for (const reverse of [false, true]) {
    const routes = new Map([
      [a.id, reverse ? aRoutes.toReversed() : aRoutes],
      [b.id, reverse ? bRoutes.toReversed() : bRoutes],
    ]);
    const candidates = eligibleFrontier(reverse ? [b, a] : [a, b], routes, (route) => route !== "0:blocked");
    const pick = chooseFrontierRoute("default", candidates, policy);
    assert.equal(pick.kind === "pick" && pick.route, "a:first");
    assert.equal(pick.kind === "pick" && pick.point, b);
    assert.match(pick.reason, /Chart metrics tied with b:middle; selector a:first comes first in lexical order/);
  }
});

test("distinguishes no eligible routes from a smol intelligence floor that cannot be met within budget", () => {
  const policy = readPreviewPolicy({ OMP_FRONTIER_SMOL_MAX_PRICE: "2", OMP_FRONTIER_SMOL_MIN_INTELLIGENCE: "50" });
  const empty = chooseFrontierRoute("smol", [], policy);
  assert.equal(empty.kind, "empty");
  assert.match(empty.reason, /no chart points.*eligible route/i);

  const candidates = frontier(point("cheap", 2, 49), point("smart", 3, 50));
  const limited = chooseFrontierRoute("smol", candidates, policy);
  assert.equal(limited.kind, "empty");
  assert.match(limited.reason, /within the price ceiling.*intelligence floor.*50/);
  const unaffected = chooseFrontierRoute("default", candidates, policy);
  assert.equal(unaffected.kind === "pick" && unaffected.route, "smart");
});

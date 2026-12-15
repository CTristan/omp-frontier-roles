import assert from "node:assert/strict";
import { test } from "node:test";
import {
  chooseFrontierRoute, eligibleFrontier, readPreviewPolicy, ROLES,
  type FrontierCandidate, type FrontierChoice, type FrontierPoint,
} from "../src/frontier.ts";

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

const middleRoles = ["smol", "default", "task"] as const;
const sharedMiddle = "Shared middle (one clear break)";
const sparseReason = "Fewer than three distinct qualifying points; using the usual role ranking.";
const noBreakReason = "No clear break (gain per extra dollar never halves); using the usual role ranking.";

/** Measure the fraction hypothesis through the existing constrained default ranking. */
function fractionPicks(candidates: readonly FrontierCandidate[]): readonly (number | undefined)[] {
  let top: FrontierPoint | undefined;
  for (const { point } of candidates) {
    if (!top || point.y > top.y || (point.y === top.y && point.x < top.x)) top = point;
  }
  const topPrice = top?.x;
  if (topPrice === undefined) return [undefined, undefined];

  return [8, 4].map((divisor) => {
    const policy = readPreviewPolicy({ OMP_FRONTIER_DEFAULT_MAX_PRICE: String(topPrice / divisor) });
    const pick = chooseFrontierRoute("default", candidates, policy);
    return pick.kind === "pick" ? pick.point.x : undefined;
  });
}

/** Check the selected coordinate, route, and reported change in marginal gains. */
function assertMiddlePick(
  pick: FrontierChoice,
  point: FrontierPoint,
  band: "Lower middle" | "Upper middle" | typeof sharedMiddle,
  route = point.id,
): void {
  assert.equal(pick.kind === "pick" && pick.route, route, pick.reason);
  assert.equal(pick.kind === "pick" && pick.point, point, pick.reason);
  const prefix = `${band} at ${point.x} USD/M: intelligence gained per extra USD/M falls from `;
  assert.ok(pick.reason.startsWith(prefix), pick.reason);
  assert.match(pick.reason.slice(prefix.length), /^[\d.e+-]+ to [\d.e+-]+ \(at least half\)\./);
  assert.doesNotMatch(pick.reason, /Only qualifying route/);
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

test("compares marginal bands with top-price fractions on the frozen Stencil samples", async (t) => {
  const openAI = [
    point("gpt-6-luna", 0.2, 27.9), point("gpt-6.1-terra", 2, 51.4),
    point("gpt-6.2-sol", 4, 57.3), point("gpt-6.3-astra", 16, 64),
  ] as const;
  const anthropic = [
    point("claude-haiku-5-5", 0.2, 36.5), point("claude-sonnet-5-5", 4, 54.7),
    point("claude-opus-5-5", 8, 59.1), point("claude-fable-5-2", 16, 64.8),
  ] as const;
  const google = [
    point("gemini-3.5-flash-lite", 0.85, 11.7), point("gemini-3.8-flash", 1.5, 30.7),
    point("gemini-4-hydrogen", 3, 54.1), point("gemini-4-neon", 6, 61.5),
  ] as const;
  const [, terra, sol] = openAI;
  const [, sonnet, , fable] = anthropic;
  const [, , hydrogen, neon] = google;
  const mixed = [...openAI, ...anthropic, ...google];
  const outlier = point("new-top", 160, 65);
  const openAIWithOutlier = [...openAI, outlier];
  const mixedWithOutlier = [...mixed, outlier];
  const anthropicWithOutlier = [...anthropic, outlier];

  /** Apply the endpoint repricing without mutating the independent baseline cases. */
  const reprice = (points: readonly FrontierPoint[]) =>
    points.map((point) => point.x === 16 ? { ...point, x: 12 } : point);
  const cases = [
    ["OpenAI", openAI, terra, sol, [2, 4]],
    ["Anthropic", anthropic, sonnet, sonnet, [0.2, 4]],
    ["Google", google, hydrogen, hydrogen, [undefined, 1.5]],
    ["Mixed", mixed, terra, neon, [2, 4]],
    ["OpenAI with $12 endpoint", reprice(openAI), terra, sol, [0.2, 2]],
    ["Mixed with $12 endpoints", reprice(mixed), terra, neon, [0.2, 3]],
    ["OpenAI without the $2 point", openAI.filter((point) => point !== terra), sol, sol, [0.2, 4]],
    ["Mixed without the $2 point", mixed.filter((point) => point !== terra), neon, neon, [0.2, 4]],
    ["OpenAI with the $160 outlier", openAIWithOutlier, terra, sol, [16, 16]],
    ["Mixed with the $160 outlier", mixedWithOutlier, terra, neon, [16, 16]],
    ["Anthropic with the $160 outlier", anthropicWithOutlier, sonnet, fable, [16, 16]],
    ["OpenAI after outlier removal", openAIWithOutlier.filter((point) => point !== outlier), terra, sol, [2, 4]],
    ["Mixed after outlier removal", mixedWithOutlier.filter((point) => point !== outlier), terra, neon, [2, 4]],
    ["Anthropic after outlier removal", anthropicWithOutlier.filter((point) => point !== outlier), sonnet, sonnet, [0.2, 4]],
  ] as const;

  const policy = readPreviewPolicy({});
  for (const [name, points, lower, upper, fractions] of cases) {
    await t.test(name, () => {
      const candidates = frontier(...points);
      for (const role of middleRoles) {
        const band = lower === upper ? sharedMiddle : role === "smol" ? "Lower middle" : "Upper middle";
        assertMiddlePick(chooseFrontierRoute(role, candidates, policy), role === "smol" ? lower : upper, band);
      }
      assert.deepEqual(fractionPicks(candidates), fractions);
    });
  }
});

test("uses eligible geometry rather than names, chart order, or faster points outside the band", () => {
  const cheap = point("quartz", 0.2, 27.9, 500);
  const lower = point("alder", 2, 51.4, 30);
  const upper = point("meteor", 4, 57.3, 20);
  const top = point("fern", 16, 64, 100);
  const blocked = point("blocked", 18, 90, 600);
  const dominated = point("dominated", 160, 50, 800);
  const points = [top, lower, blocked, cheap, dominated, upper];
  const routes = new Map(points.map(({ id }) => [id, [id === blocked.id ? "blocked:only" : id]]));
  const candidates = eligibleFrontier(points, routes, (route) => route !== "blocked:only");
  const policy = readPreviewPolicy({});

  for (const role of middleRoles) {
    const pick = chooseFrontierRoute(role, candidates, policy);
    if (role === "smol") {
      assertMiddlePick(pick, lower, "Lower middle");
      assert.match(pick.reason, /falls from 13\.06 to 2\.950? \(at least half\)/);
    } else {
      assertMiddlePick(pick, upper, "Upper middle");
      assert.match(pick.reason, /falls from 2\.950? to 0\.5583 \(at least half\)/);
    }
  }
  assert.deepEqual(candidates.map(({ point }) => point), [top, lower, cheap, upper]);
});

test("preserves throughput and selector ties between routes at the exact break coordinate", () => {
  const cheap = point("cheap", 1, 10, 100);
  const known = point("z-measured", 2, 14, 40);
  const other = point("a-measured", 2, 14, 40);
  const unknown = point("unmeasured", 2, 14);
  const top = point("top", 3, 16, 200);
  const policy = readPreviewPolicy({});
  const cases = [
    {
      knownRoutes: ["z:measured"], otherRoutes: [], winner: known, route: "z:measured",
      reason: /Higher throughput than 0:unknown \(40 tokens\/s vs unknown\)/,
    },
    {
      knownRoutes: ["z:measured", "a:first", "0:blocked"], otherRoutes: ["y:other", "b:next"], winner: known, route: "a:first",
      reason: /Chart metrics tied with b:next; selector a:first comes first in lexical order/,
    },
    {
      knownRoutes: ["z:measured", "a:first"], otherRoutes: ["a:first"], winner: other, route: "a:first",
    },
  ];

  for (const { knownRoutes, otherRoutes, winner, route, reason } of cases) {
    const points = [cheap, unknown, known, other, top];
    const entries = [
      [cheap.id, [cheap.id]], [unknown.id, ["0:unknown"]], [known.id, knownRoutes],
      [other.id, otherRoutes], [top.id, [top.id]],
    ] as const;
    for (const reverse of [false, true]) {
      const routes = new Map(entries.map(([id, selectors]) => [id, reverse ? selectors.toReversed() : selectors]));
      const candidates = eligibleFrontier(reverse ? points.toReversed() : points, routes, (route) => route !== "0:blocked");
      for (const role of middleRoles) {
        const pick = chooseFrontierRoute(role, candidates, policy);
        assertMiddlePick(pick, winner, sharedMiddle, route);
        if (reason) assert.match(pick.reason, reason);
      }
    }
  }
});

test("ignores malformed coordinates before dominance but keeps explicit zero", () => {
  const unusable = [
    { id: "missing-price", label: "missing-price", y: 100 },
    { id: "missing-score", label: "missing-score", x: 0 },
    ...[null, NaN, Infinity, -Infinity, "1"].flatMap((value, index) => [
      { ...point(`bad-price-${index}`, 0, 100, 1_000), x: value },
      { ...point(`bad-score-${index}`, 0, 0, 1_000), y: value },
    ]),
    point("negative-price", -1, 100, 1_000),
  ] as unknown as FrontierPoint[];
  const free = point("free", 0, 0);
  const middle = point("middle", 1, 4);
  const top = point("top", 2, 6);
  const candidates = frontier(top, ...unusable, middle, free);
  assert.deepEqual(candidates.map(({ point }) => point), [top, middle, free]);

  assertMiddlePick(chooseFrontierRoute("default", candidates, readPreviewPolicy({})), middle, sharedMiddle);
  const freePick = chooseFrontierRoute("smol", candidates, readPreviewPolicy({ OMP_FRONTIER_SMOL_MAX_PRICE: "0" }));
  assert.equal(freePick.kind === "pick" && freePick.route, free.id);
  assert.match(freePick.reason, /Blended list price ceiling: 0 USD\/M/);

  assert.deepEqual(chooseFrontierRoute("default", frontier(...unusable), readPreviewPolicy({})), {
    kind: "empty", reason: "No chart points with price and intelligence have an eligible route.",
  });
});

test("uses the usual rankings when there are only one or two distinct qualifying coordinates", () => {
  const fast = point("fast", 1, 10, 40);
  const slow = point("slow", 1, 10, 20);
  const top = point("top", 3, 16, 5);
  const policy = readPreviewPolicy({});
  const cases = [
    [frontier(fast, slow), fast],
    [frontier(top, slow, fast), top],
  ] as const;

  for (const [candidates, upper] of cases) {
    for (const role of middleRoles) {
      const expected = role === "smol" ? fast : upper;
      const pick = chooseFrontierRoute(role, candidates, policy);
      assert.equal(pick.kind === "pick" && pick.route, expected.id);
      assert.ok(pick.reason.startsWith(sparseReason), pick.reason);
      assert.match(pick.reason, expected === fast ? /Higher throughput than slow/ : /Higher intelligence than fast/);
    }
  }
});

test("uses the usual rankings on a constant-return frontier even when both fractions are filled", () => {
  const candidates = frontier(point("cheap", 0.5, 11, 20), point("fast", 1, 12, 100), point("near", 2, 14, 50), point("top", 8, 26, 10));
  const policy = readPreviewPolicy({});
  assert.deepEqual(fractionPicks(candidates), [1, 2]);
  for (const role of middleRoles) {
    const pick = chooseFrontierRoute(role, candidates, policy);
    assert.equal(pick.kind === "pick" && pick.route, role === "smol" ? "fast" : "top");
    assert.ok(pick.reason.startsWith(noBreakReason), pick.reason);
    assert.match(pick.reason, role === "smol" ? /Higher throughput than near/ : /Higher intelligence than near/);
  }
});

test("requires positive finite slopes and an inclusive halving before display rounding", () => {
  const cheap = point("cheap", 1, 10, 100);
  const middle = point("middle", 2, 14);
  const exact = frontier(cheap, middle, point("top", 3, 16));
  const policy = readPreviewPolicy({});
  for (const role of middleRoles) {
    const pick = chooseFrontierRoute(role, exact, policy);
    assertMiddlePick(pick, middle, sharedMiddle);
    assert.match(pick.reason, /falls from 4(?:\.000)? to 2(?:\.000)? \(at least half\)/);
  }

  const noBreaks = [
    frontier(cheap, middle, point("top", 3, 16.01)),
    frontier(cheap, middle, point("top", 3, 16.0001)),
    frontier(point("cheap", 0, 0, 100), point("middle", Number.MIN_VALUE, 1), point("top", 1, 2)),
    frontier(point("cheap", 0, 0, 100), point("middle", 1, 1), point("top", Number.MAX_VALUE, 1 + Number.EPSILON)),
  ];
  for (const candidates of noBreaks) {
    for (const role of middleRoles) {
      const pick = chooseFrontierRoute(role, candidates, policy);
      assert.equal(pick.kind === "pick" && pick.route, role === "smol" ? cheap.id : "top");
      assert.ok(pick.reason.startsWith(noBreakReason), pick.reason);
    }
  }
});

test("applies the smol floor before bands and only bypasses bands for roles with a ceiling", () => {
  const cheap = point("cheap", 0.2, 27.9, 200);
  const lower = point("lower", 2, 51.4, 30);
  const upper = point("upper", 4, 57.3, 20);
  const top = point("top", 16, 64, 100);
  const candidates = frontier(cheap, lower, upper, top);

  const inclusiveFloor = readPreviewPolicy({ OMP_FRONTIER_SMOL_MIN_INTELLIGENCE: "51.4" });
  const floorPick = chooseFrontierRoute("smol", candidates, inclusiveFloor);
  assertMiddlePick(floorPick, upper, sharedMiddle);
  assert.match(floorPick.reason, /Intelligence floor: 51\.4\.$/);
  const impossibleFloor = readPreviewPolicy({ OMP_FRONTIER_SMOL_MIN_INTELLIGENCE: "65" });
  assert.deepEqual(chooseFrontierRoute("smol", candidates, impossibleFloor), {
    kind: "empty", reason: "No eligible frontier point meets the intelligence floor (65).",
  });

  for (const role of ROLES) {
    if (role === "smol") continue;
    const pick = chooseFrontierRoute(role, candidates, impossibleFloor);
    if (role === "default" || role === "task") {
      assertMiddlePick(pick, upper, "Upper middle");
    } else {
      assert.equal(pick.kind === "pick" && pick.route, role === "tiny" || role === "widget" ? cheap.id : top.id);
      assert.match(pick.reason, /^(Higher throughput|Lower blended list price|Higher intelligence)/);
    }
  }

  for (const role of middleRoles) {
    for (const ceiling of [16, 0]) {
      const policy = readPreviewPolicy({ [`OMP_FRONTIER_${role.toUpperCase()}_MAX_PRICE`]: String(ceiling) });
      const pick = chooseFrontierRoute(role, candidates, policy);
      if (ceiling === 0) {
        assert.deepEqual(pick, {
          kind: "empty", reason: "No eligible frontier point meets the blended list price ceiling (0 USD/M).",
        });
      } else {
        assert.equal(pick.kind === "pick" && pick.route, role === "smol" ? cheap.id : top.id);
        assert.match(pick.reason, role === "smol" ? /^Higher throughput/ : /^Higher intelligence/);
        assert.match(pick.reason, /Blended list price ceiling: 16 USD\/M\.$/);
      }
      for (const peer of middleRoles) {
        if (peer === role) continue;
        assertMiddlePick(chooseFrontierRoute(peer, candidates, policy),
          peer === "smol" ? lower : upper, peer === "smol" ? "Lower middle" : "Upper middle");
      }
    }
  }
});

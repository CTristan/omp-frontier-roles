export const ROLES = ["default", "smol", "slow", "vision", "plan", "commit", "tiny", "memory", "task", "advisor", "widget"] as const;
export type Role = (typeof ROLES)[number];

export interface FrontierPoint {
  id: string;
  label: string;
  x: number;
  y: number;
  size?: number | null | undefined;
}

export interface FrontierCandidate {
  point: FrontierPoint;
  routes: readonly string[];
}

export interface PreviewPolicy {
  readonly maxPrice: Readonly<Partial<Record<Role, number>>>;
  readonly smolMinIntelligence?: number;
}

/** Read an optional non-negative decimal setting without coercing blank values to zero. */
function readLimit(env: Readonly<Record<string, string | undefined>>, key: string): number | undefined {
  const raw = env[key];
  if (raw === undefined) return undefined;
  const text = raw.trim();
  const value = Number(text);
  if (!/^\+?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text) || !Number.isFinite(value)) {
    throw new Error(`${key} must be a finite non-negative decimal number; unset it to remove the limit.`);
  }
  return value;
}

/** Parse preview limits from environment variables; absent settings leave the frontier unbounded. */
export function readPreviewPolicy(env: Readonly<Record<string, string | undefined>>): PreviewPolicy {
  const maxPrice: Partial<Record<Role, number>> = {};
  for (const role of ROLES) {
    const value = readLimit(env, `OMP_FRONTIER_${role.toUpperCase()}_MAX_PRICE`);
    if (value !== undefined) maxPrice[role] = value;
  }
  const smolMinIntelligence = readLimit(env, "OMP_FRONTIER_SMOL_MIN_INTELLIGENCE");
  return smolMinIntelligence === undefined ? { maxPrice } : { maxPrice, smolMinIntelligence };
}

/** Keep usable chart points not beaten on cost or intelligence by another route-eligible point. */
export function eligibleFrontier(
  points: readonly FrontierPoint[],
  routesByPoint: ReadonlyMap<string, readonly string[]>,
  accepts: (selector: string) => boolean,
): readonly FrontierCandidate[] {
  const eligible: FrontierCandidate[] = [];
  for (const point of points) {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y) || point.x < 0) continue;
    const routes = routesByPoint.get(point.id)?.filter((selector) => accepts(selector));
    if (routes?.length) eligible.push({ point, routes });
  }

  return eligible.filter(({ point }) => !eligible.some(({ point: other }) =>
    other.x <= point.x && other.y >= point.y && (other.x < point.x || other.y > point.y),
  ));
}

type Break = { point: FrontierPoint; before: number; after: number };

/** Compute the intelligence gained per extra USD/M between two points in price order. */
function marginal(a: FrontierPoint, b: FrontierPoint): number {
  return (b.y - a.y) / (b.x - a.x);
}

/** Find the first two halvings in marginal intelligence among points meeting the role's floor. */
function middleBreaks(
  candidates: readonly FrontierCandidate[],
  floor: number | undefined,
): { lower?: Break; upper?: Break; sparse: boolean } {
  const points: FrontierPoint[] = [];
  for (const { point } of candidates) {
    if (floor === undefined || point.y >= floor) points.push(point);
  }
  points.sort((a, b) => a.x - b.x);

  // Collapse duplicate coordinates only in this working array.
  let distinct = 0;
  for (const point of points) {
    const previous = points[distinct - 1];
    if (previous?.x === point.x && previous.y === point.y) continue;
    points[distinct++] = point;
  }
  if (distinct < 3) return { sparse: true };

  // Reuse the front of the array as the concave chain's stack, merging flat or rising gains.
  let length = 0;
  for (let i = 0; i < distinct; i++) {
    const point = points[i]!;
    while (length >= 2 && marginal(points[length - 1]!, point) >= marginal(points[length - 2]!, points[length - 1]!)) {
      length--;
    }
    points[length++] = point;
  }

  let lower: Break | undefined;
  let before = marginal(points[0]!, points[1]!);
  for (let i = 1; i < length - 1; i++) {
    const point = points[i]!;
    const after = marginal(point, points[i + 1]!);
    if (before > 0 && after > 0 && Number.isFinite(before) && Number.isFinite(after) && after <= before / 2) {
      const next = { point, before, after };
      if (lower) return { lower, upper: next, sparse: false };
      lower = next;
    }
    before = after;
  }
  return lower ? { lower, sparse: false } : { sparse: false };
}

const throughputFirst = ["highest throughput", "lowest blended list price", "highest intelligence"] as const;
const intelligenceThenThroughput = ["highest intelligence", "highest throughput", "lowest blended list price"] as const;
const intelligenceThenPrice = ["highest intelligence", "lowest blended list price", "highest throughput"] as const;
type Criterion = (typeof throughputFirst)[number];

const priority = {
  default: intelligenceThenThroughput,
  smol: throughputFirst,
  slow: intelligenceThenPrice,
  vision: intelligenceThenPrice,
  plan: intelligenceThenPrice,
  commit: intelligenceThenPrice,
  tiny: throughputFirst,
  memory: intelligenceThenPrice,
  task: intelligenceThenThroughput,
  advisor: intelligenceThenPrice,
  widget: ["lowest blended list price", "highest intelligence", "highest throughput"],
} as const satisfies Record<Role, readonly Criterion[]>;

/** Return a positive value when the first point wins on the given chart metric. */
function compareMetric(criterion: Criterion, a: FrontierPoint, b: FrontierPoint): number {
  switch (criterion) {
    // OMP emits throughput only when it is finite and strictly positive.
    case "highest throughput": return (a.size ?? 0) - (b.size ?? 0);
    case "lowest blended list price": return b.x - a.x;
    case "highest intelligence": return a.y - b.y;
  }
}

type RankedRoute = { point: FrontierPoint; route: string };

/** Compare routes by the role's chart priorities, followed by selector and point ID. */
function outranks(criteria: readonly Criterion[], point: FrontierPoint, route: string, other: RankedRoute): boolean {
  if (point !== other.point) {
    for (const criterion of criteria) {
      const difference = compareMetric(criterion, point, other.point);
      if (difference !== 0) return difference > 0;
    }
  }
  return route < other.route || (route === other.route && point.id < other.point.id);
}

/** Render a chart rate without assuming missing throughput is zero. */
function throughput(point: FrontierPoint): string {
  return point.size == null ? "unknown" : `${point.size} tokens/s`;
}

/** State the first metric or selector that separates the winner from its closest alternative. */
function explainPick(criteria: readonly Criterion[], best: RankedRoute, alternative: RankedRoute | undefined): string {
  if (!alternative) return "Only qualifying route.";
  const { point } = best;
  const other = alternative.point;
  for (const criterion of criteria) {
    if (compareMetric(criterion, point, other) === 0) continue;
    switch (criterion) {
      case "highest throughput":
        return `Higher throughput than ${alternative.route} (${throughput(point)} vs ${throughput(other)}).`;
      case "lowest blended list price":
        return `Lower blended list price than ${alternative.route} (${point.x} vs ${other.x} USD/M).`;
      case "highest intelligence":
        return `Higher intelligence than ${alternative.route} (${point.y} vs ${other.y}).`;
    }
  }
  if (best.route !== alternative.route) {
    return `Chart metrics tied with ${alternative.route}; selector ${best.route} comes first in lexical order.`;
  }
  if (point.id !== other.id) {
    return `Chart metrics and selector tied; point ID ${point.id} comes first in lexical order.`;
  }
  return "Chart metrics, selector and point ID tied.";
}

export type FrontierChoice = ({ kind: "pick"; reason: string } & RankedRoute)
  | { kind: "empty"; reason: string };

/** Choose from the role-eligible frontier using inclusive limits, automatic bands and stable route ties. */
export function chooseFrontierRoute(
  role: Role,
  candidates: readonly FrontierCandidate[],
  policy: PreviewPolicy,
): FrontierChoice {
  if (candidates.length === 0) {
    return { kind: "empty", reason: "No chart points with price and intelligence have an eligible route." };
  }
  const ceiling = policy.maxPrice[role];
  const floor = role === "smol" ? policy.smolMinIntelligence : undefined;
  const middle = ceiling === undefined && (role === "smol" || role === "default" || role === "task")
    ? middleBreaks(candidates, floor)
    : undefined;
  const selected = role === "smol" ? middle?.lower : middle?.upper ?? middle?.lower;
  const criteria = priority[role];
  let withinCeiling = false;
  let best: RankedRoute | undefined;
  let alternative: RankedRoute | undefined;

  for (const { point, routes } of candidates) {
    if (ceiling !== undefined && point.x > ceiling) continue;
    withinCeiling = true;
    if (floor !== undefined && point.y < floor) continue;
    if (selected && (point.x !== selected.point.x || point.y !== selected.point.y)) continue;
    for (const route of routes) {
      if (!best || outranks(criteria, point, route, best)) {
        alternative = best;
        best = { point, route };
      } else if (!alternative || outranks(criteria, point, route, alternative)) {
        alternative = { point, route };
      }
    }
  }

  if (!withinCeiling) {
    return { kind: "empty", reason: `No eligible frontier point meets the blended list price ceiling (${ceiling} USD/M).` };
  }
  if (!best) {
    const scope = ceiling === undefined ? "No eligible frontier point" : "No eligible frontier point within the price ceiling";
    return { kind: "empty", reason: `${scope} meets the intelligence floor (${floor}).` };
  }

  let reason: string;
  if (selected) {
    const band = middle?.upper
      ? role === "smol" ? "Lower middle" : "Upper middle"
      : "Shared middle (one clear break)";
    const { point, before, after } = selected;
    reason = `${band} at ${point.x} USD/M: intelligence gained per extra USD/M falls from `
      + `${before.toPrecision(4)} to ${after.toPrecision(4)} (at least half).`;
    if (alternative) reason += ` ${explainPick(criteria, best, alternative)}`;
  } else {
    reason = explainPick(criteria, best, alternative);
    if (middle) {
      const fallback = middle.sparse
        ? "Fewer than three distinct qualifying points"
        : "No clear break (gain per extra dollar never halves)";
      reason = `${fallback}; using the usual role ranking. ${reason}`;
    }
  }
  if (ceiling !== undefined) reason += ` Blended list price ceiling: ${ceiling} USD/M.`;
  if (floor !== undefined) reason += ` Intelligence floor: ${floor}.`;
  return { kind: "pick", ...best, reason };
}

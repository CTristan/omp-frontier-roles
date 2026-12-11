export const ROLES = ["smol", "default", "slow", "plan"] as const;
export type Role = (typeof ROLES)[number];

export interface FrontierPoint {
  id: string;
  label: string;
  x: number;
  y: number;
  size?: number | null | undefined;
}

/** Filter routes first, then keep chart points not beaten on cost or intelligence without a trade-off. */
export function eligibleFrontier(
  points: readonly FrontierPoint[],
  routesByPoint: ReadonlyMap<string, readonly string[]>,
  accepts: (selector: string) => boolean,
): readonly { point: FrontierPoint; routes: readonly string[] }[] {
  const eligible: { point: FrontierPoint; routes: readonly string[] }[] = [];
  for (const point of points) {
    const routes = routesByPoint.get(point.id)?.filter((selector) => accepts(selector));
    if (routes?.length) eligible.push({ point, routes });
  }

  return eligible.filter(({ point }) => !eligible.some(({ point: other }) =>
    other.x <= point.x && other.y >= point.y && (other.x < point.x || other.y > point.y),
  ));
}

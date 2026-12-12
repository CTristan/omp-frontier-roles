# OMP Frontier Roles

OMP Frontier Roles is designed to assign models to unset `@smol`, `@default`, `@slow`, and `@plan` roles based on their position on the price–intelligence frontier, using OMP's built-in model catalog. The current extension is preview-only; automatic assignment is not implemented yet.

## Planned role assignment

When enabled, the plugin will compare eligible routes at session startup. It will pick `@smol` for throughput within a price ceiling and above an intelligence floor, and pick `@default`, `@slow`, and `@plan` for intelligence within their respective price ceilings.

Assignments will apply only to the current session. Explicit role settings take precedence, and roles with no qualifying route keep OMP's native choice. The plugin will not write settings or manage quota. See [issue #3](../../issues/3) for the implementation plan.

## Preview roles today

From this checkout, launch OMP with the extension explicitly loaded:

```sh
omp --extension ./src/index.ts
```

In the OMP session, run `/frontier-roles preview`. For each role, the command shows the explicit setting, OMP's native pick, and the route the frontier policy would choose. It explains the choice or why no route qualifies. The preview reports whether OMP's usage-aware fallback is enabled, but does not change settings or check quota.

The policy filters the built-in model catalog for role eligibility before computing each price–intelligence frontier. Exact frontier ties stay in the results. The policy then applies the role's limits and ranks the remaining candidates:

| Role | Ranking, in order |
| --- | --- |
| `@smol` | Higher throughput, lower price, higher intelligence |
| `@default` | Higher intelligence, higher throughput, lower price |
| `@slow`, `@plan` | Higher intelligence, lower price, higher throughput |

Throughput is output tokens per second, not task latency. Unknown throughput ranks after measured throughput when the policy compares speed. A stable route selector order breaks remaining ties.

### Preview policy settings

Set these environment variables before launching OMP. Limits are inclusive and must be finite, nonnegative numbers. An unset variable leaves that limit unbounded.

| Variable | Limit |
| --- | --- |
| `OMP_FRONTIER_SMOL_MAX_PRICE` | `@smol` price ceiling in blended USD per million tokens |
| `OMP_FRONTIER_DEFAULT_MAX_PRICE` | `@default` price ceiling in blended USD per million tokens |
| `OMP_FRONTIER_SLOW_MAX_PRICE` | `@slow` price ceiling in blended USD per million tokens |
| `OMP_FRONTIER_PLAN_MAX_PRICE` | `@plan` price ceiling in blended USD per million tokens |
| `OMP_FRONTIER_SMOL_MIN_INTELLIGENCE` | `@smol` intelligence floor in the model picker's chart units |

The chart uses blended list prices, not per-route billing, your effective subscription cost, discounts, or remaining quota. Models without cost or intelligence data on the chart cannot appear in the preview. The extension targets OMP `19.5.1` and uses internal model picker APIs, so other OMP versions may be incompatible.

## Local checks

Use Node.js `22.18.0` or later. No dependencies need to be installed.

```sh
npm run check
npm test
```

`npm run check` checks the syntax of both TypeScript source files. `npm test` runs the frontier unit tests with Node's native TypeScript stripping.

# OMP Frontier Roles

OMP Frontier Roles uses OMP's built-in model catalog to recommend models for `@smol`, `@default`, `@slow`, and `@plan` from the price–intelligence frontier. You can preview the picks or opt in to filling unset roles at session startup.

## Preview roles

From this checkout, launch OMP with the extension explicitly loaded:

```sh
omp --extension ./src/index.ts
```

In the OMP session, run `/frontier-roles preview`. For each role, the command shows the explicit setting, OMP's native pick, and the route the frontier policy would choose. It explains the choice or why no route qualifies. The preview reports whether OMP's usage-aware fallback is enabled, but does not change settings or check quota.

## Assign unset roles at startup

Startup assignment is off by default. Set `OMP_FRONTIER_ASSIGN_ON_START=1` when launching OMP to apply the same policy used by preview:

```sh
OMP_FRONTIER_ASSIGN_ON_START=1 omp --extension ./src/index.ts
```

The plugin fills only unset core roles. It leaves existing global, project, preset, and session assignments in place, including explicit clears in a preset or config overlay. If no route qualifies, the plugin explains why and leaves OMP's native choice in place.

Picks last only for the session. They do not change the initial or current chat model, write configuration files, or change OMP's retry, quota, or fallback settings. You can still change or clear a role in OMP. A role configured by a file edit takes precedence after OMP reloads the file.

Starting OMP with `--resume` runs startup assignment after OMP restores the saved chat model. Switching to a different session in the same process (for example, with `/new` or `/resume`) releases the plugin's picks without applying new ones.

## Frontier selection policy

The policy filters the built-in model catalog for role eligibility before computing each price–intelligence frontier. Exact frontier ties stay in the results. The policy then applies the role's limits and ranks the remaining candidates:

| Role | Ranking, in order |
| --- | --- |
| `@smol` | Higher throughput, lower price, higher intelligence |
| `@default` | Higher intelligence, higher throughput, lower price |
| `@slow`, `@plan` | Higher intelligence, lower price, higher throughput |

Throughput is output tokens per second, not task latency. Unknown throughput ranks after measured throughput when the policy compares speed. A stable route selector order breaks remaining ties.

### Policy settings

Set these environment variables before launching OMP. Limits are inclusive and must be finite, nonnegative numbers. An unset variable leaves that limit unbounded.

| Variable | Limit |
| --- | --- |
| `OMP_FRONTIER_SMOL_MAX_PRICE` | `@smol` price ceiling in blended USD per million tokens |
| `OMP_FRONTIER_DEFAULT_MAX_PRICE` | `@default` price ceiling in blended USD per million tokens |
| `OMP_FRONTIER_SLOW_MAX_PRICE` | `@slow` price ceiling in blended USD per million tokens |
| `OMP_FRONTIER_PLAN_MAX_PRICE` | `@plan` price ceiling in blended USD per million tokens |
| `OMP_FRONTIER_SMOL_MIN_INTELLIGENCE` | `@smol` intelligence floor in the model picker's chart units |

The chart uses blended list prices, not per-route billing, your effective subscription cost, discounts, or remaining quota. Models without cost or intelligence data on the chart are excluded from both preview and startup assignment.

## Compatibility

The extension targets OMP `19.5.1`. Startup assignment is disabled on other versions and in hosts that expose only mirrored settings. If a required OMP API is unavailable, the plugin reports the reason and leaves OMP's native selection in place.

OMP cannot distinguish an in-memory rewrite of the same selector by another extension from the plugin's original pick. If another extension rewrites a role to the exact same value without saving it, Frontier Roles may still release that pick when the session ends.

## Local checks

Use Node.js `22.18.0` or later. No dependencies need to be installed.

```sh
npm run check
npm test
```

`npm run check` checks the syntax of both TypeScript source files. `npm test` runs the frontier unit tests with Node's native TypeScript stripping.

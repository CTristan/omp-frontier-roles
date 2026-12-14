# OMP Frontier Roles

OMP Frontier Roles previews model choices on the price–intelligence frontier using candidates from OMP's built-in model picker. It does not assign models.

The project requires seven roles: `@default`, `@smol`, `@slow`, `@tiny`, `@memory`, `@advisor`, and `@widget`. The plan is to assign models at session startup only for unset roles and only for that session. Explicit settings would take precedence. If no route qualifies, the role would keep OMP's native choice. The extension would not write settings or manage quota.

## Model roles

[OMP 19.5.1's role registry](https://github.com/can1357/oh-my-pi/blob/v19.5.1/packages/coding-agent/src/config/model-roles.ts#L56-L69) accepts models of kind `tiny` or `chat` for `@tiny` and `@memory`. The other five required roles accept only `chat`. Eligibility tells you which models OMP can use, not how well they do the work.

The picker's chart reports blended list price, intelligence, and, when available, output tokens per second. It cannot tell you how long a task will take, how reliably a model uses tools, or whether its answers are factually accurate. The last column gives our recommendations, not checks the preview runs.

| Role | What OMP uses it for | What to look for in a model |
| --- | --- | --- |
| `@default` | Handles [ordinary interactive turns](https://github.com/can1357/oh-my-pi/blob/v19.5.1/README.md#L355), from understanding a request to working through it with tools. | Choose a generalist that can follow changing instructions, edit code, and verify the result across turns. Balance accuracy with response time and cost for everyday use. |
| `@smol` | Runs bounded work such as [Scout’s code searches](https://github.com/can1357/oh-my-pi/blob/v19.5.1/packages/coding-agent/src/prompts/agents/scout.md#L1-L7) and [Sonic’s mechanical edits](https://github.com/can1357/oh-my-pi/blob/v19.5.1/packages/coding-agent/src/task/agents.ts#L63-L72). | Favor fast, inexpensive tool use across parallel tasks. A scout should return the relevant files and evidence without a second search by the caller. |
| `@slow` | Handles deep reasoning, such as the [Reviewer’s assessment of whether a change is correct](https://github.com/can1357/oh-my-pi/blob/v19.5.1/packages/coding-agent/src/prompts/agents/reviewer.md#L1-L19). | Prefer reasoning quality over turnaround time. Look for a model that can trace a change across callers and explain the input that would trigger a regression. |
| `@tiny` | [Generates short session titles](https://github.com/can1357/oh-my-pi/blob/v19.5.1/packages/coding-agent/src/utils/title-generator.ts#L156-L169) from the conversation. | Favor low delay and low cost for short requests. The title should name the task, not answer the prompt or add commentary. |
| `@memory` | [Extracts and consolidates durable facts for Mnemopi](https://github.com/can1357/oh-my-pi/blob/v19.5.1/packages/coding-agent/src/mnemopi/backend.ts#L553-L713) when it uses OMP’s model routing. | Favor fidelity over speed. Keep the latest corrected value, merge duplicates, and [return `NO_FACTS` for a greeting](https://github.com/can1357/oh-my-pi/blob/v19.5.1/packages/coding-agent/src/prompts/system/memory-extraction-system.md). |
| `@advisor` | [Reviews the primary agent’s work](https://github.com/can1357/oh-my-pi/blob/v19.5.1/docs/advisor-watchdog.md) as the transcript changes. It can inspect the workspace and flag a problem without taking over the task. | Prefer a reviewer that catches consequential mistakes, cites evidence, and knows when to stay quiet. A model that solves a problem well can still raise too many false alarms. |
| `@widget` | [Turns a job brief and redacted output samples](https://github.com/can1357/oh-my-pi/blob/v19.5.1/packages/coding-agent/src/job-widgets/author.ts) into [rules for extracting and displaying progress](https://github.com/can1357/oh-my-pi/blob/v19.5.1/packages/coding-agent/src/job-widgets/spec.ts#L1-L7). | Prefer a low-cost model that follows the tool schema and writes rules that match the logs. For `7/10 tests passed`, it must distinguish passed tests from total tests. |

Keep all seven roles independently selectable. You don't need seven different models. Share a model only if it meets the criteria for each role.

[OMP's fallback rules](https://github.com/can1357/oh-my-pi/blob/v19.5.1/packages/coding-agent/src/config/model-resolver.ts#L1325-L1354) give you a starting point for sharing. When unset, `@tiny` and `@widget` fall back to `@smol`, and `@memory` falls back to `@tiny`. An unset `@advisor` uses an explicitly configured `@slow` or, if `@slow` is unset, OMP's built-in slow priority list. It does not inherit the primary model through an unset `@slow`. These are OMP fallbacks, not plugin aliases or guarantees that two roles will use the same model.

A good title writer may [retain small talk or lose a correction](https://github.com/can1357/oh-my-pi/blob/v19.5.1/docs/local-models.md#L155-L181). If it keeps both ports after “Use port 8000, correction: 8080,” keep it for `@tiny` but choose another model for `@memory`. Only `8080` is current. `@memory` does not control every memory backend, retrieval, or embeddings.

A strong solver may miss its own assumptions in review. If it does, choose `@advisor` separately from the primary model.

## Preview roles today

From this checkout, launch OMP with the extension explicitly loaded:

```sh
omp --extension ./src/index.ts
```

In the OMP session, run `/frontier-roles preview`. The command previews only `@smol`, `@default`, `@slow`, and `@plan`. `@plan` is part of the current preview, not one of the seven required roles.

For each of the four roles, the command shows the explicit setting, OMP's native pick, and the route the frontier policy would choose. It explains the choice or why no route qualifies. The preview reports whether OMP's usage-aware fallback is enabled, but does not change settings or check quota.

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

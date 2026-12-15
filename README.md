# OMP Frontier Roles

OMP Frontier Roles previews model choices on the price–intelligence frontier using candidates from OMP's built-in model picker. It does not assign models.

The project requires seven roles: `@default`, `@smol`, `@slow`, `@tiny`, `@memory`, `@advisor`, and `@widget`. The plan is to assign models at session startup only for unset roles and only for that session. Explicit settings would take precedence. If no route qualifies, the role would keep OMP's native choice. The extension would not write settings or manage quota.

## Model roles

[OMP 19.5.1's role registry](https://github.com/can1357/oh-my-pi/blob/v19.5.1/packages/coding-agent/src/config/model-roles.ts#L56-L69) defines 11 chat roles. `@tiny` and `@memory` accept models of kind `tiny` or `chat`; the other nine accept only `chat`. `@judge` can use chat models, but OMP lists it separately as a kind role. Registry eligibility does not tell you whether a model can do the job.

The picker's chart reports blended list price, intelligence, and, when available, output tokens per second. It cannot tell you how long a task will take, how reliably a model uses tools, or whether its answers are factually accurate. The last column gives our recommendations, not checks the preview runs.

| Role | What OMP uses it for | What to look for in a model |
| --- | --- | --- |
| `@default` | Handles [ordinary interactive turns](https://github.com/can1357/oh-my-pi/blob/v19.5.1/README.md#L355), from understanding a request to working through it with tools. | Choose a generalist that can follow changing instructions, edit code, and verify the result across turns. Balance accuracy with response time and cost for everyday use. |
| `@smol` | Runs bounded work such as [Scout’s code searches](https://github.com/can1357/oh-my-pi/blob/v19.5.1/packages/coding-agent/src/prompts/agents/scout.md#L1-L7) and [Sonic’s mechanical edits](https://github.com/can1357/oh-my-pi/blob/v19.5.1/packages/coding-agent/src/task/agents.ts#L63-L72). | Favor fast, inexpensive tool use across parallel tasks. A scout should return the relevant files and evidence without a second search by the caller. |
| `@slow` | Handles deep reasoning, such as the [Reviewer’s assessment of whether a change is correct](https://github.com/can1357/oh-my-pi/blob/v19.5.1/packages/coding-agent/src/prompts/agents/reviewer.md#L1-L19). | Prefer reasoning quality over turnaround time. Look for a model that can trace a change across callers and explain the input that would trigger a regression. |
| `@vision` | [Describes attached images](https://github.com/can1357/oh-my-pi/blob/v19.5.1/packages/coding-agent/src/utils/image-vision-fallback.ts#L135-L169) when the active model cannot take them directly. OMP tries `@vision` first in that fallback and checks that the resolved route can send image input. | Require image input support on the route. Check whether the model reads small text in screenshots and distinguishes what it sees from what it infers. |
| `@plan` | [Selects the active model in plan mode](https://github.com/can1357/oh-my-pi/blob/v19.5.1/packages/coding-agent/src/modes/interactive-mode.ts#L4488-L4525), not just for a one-shot plan draft. | Favor a model that investigates before proposing changes, keeps constraints in view, and identifies dependencies and verification steps. |
| `@commit` | [Selects the primary model for commit generation](https://github.com/can1357/oh-my-pi/blob/v19.5.1/packages/coding-agent/src/commit/model-selection.ts#L36-L49) unless the caller overrides it. The pipeline uses the model for analysis and changelog work as well as the message. | Check that it identifies the main change across a multi-file diff, follows the project's message format, and does not invent intent. |
| `@tiny` | [Generates short session titles](https://github.com/can1357/oh-my-pi/blob/v19.5.1/packages/coding-agent/src/utils/title-generator.ts#L156-L169) from the conversation. | Favor low delay and low cost for short requests. The title should name the task, not answer the prompt or add commentary. |
| `@memory` | [Extracts and consolidates durable facts for Mnemopi](https://github.com/can1357/oh-my-pi/blob/v19.5.1/packages/coding-agent/src/mnemopi/backend.ts#L553-L713) when it uses OMP’s model routing. | Favor fidelity over speed. Keep the latest corrected value, merge duplicates, and [return `NO_FACTS` for a greeting](https://github.com/can1357/oh-my-pi/blob/v19.5.1/packages/coding-agent/src/prompts/system/memory-extraction-system.md). |
| `@task` | Selects the model for the [general-purpose built-in subagent](https://github.com/can1357/oh-my-pi/blob/v19.5.1/packages/coding-agent/src/task/agents.ts#L44-L62). An explicit request or agent model override [takes precedence](https://github.com/can1357/oh-my-pi/blob/v19.5.1/packages/coding-agent/src/config/model-resolver.ts#L1505-L1541). | Choose a generalist that can use tools, make edits, verify the result, and stay within its delegated scope. Do not assume the same model will also suit Scout or Reviewer. |
| `@advisor` | [Reviews the primary agent’s work](https://github.com/can1357/oh-my-pi/blob/v19.5.1/docs/advisor-watchdog.md) as the transcript changes. It can inspect the workspace and flag a problem without taking over the task. | Prefer a reviewer that catches consequential mistakes, cites evidence, and knows when to stay quiet. A model that solves a problem well can still raise too many false alarms. |
| `@widget` | [Turns a job brief and redacted output samples](https://github.com/can1357/oh-my-pi/blob/v19.5.1/packages/coding-agent/src/job-widgets/author.ts) into [rules for extracting and displaying progress](https://github.com/can1357/oh-my-pi/blob/v19.5.1/packages/coding-agent/src/job-widgets/spec.ts#L1-L7). | Prefer a low-cost model that follows the tool schema and writes rules that match the logs. For `7/10 tests passed`, it must distinguish passed tests from total tests. |

Evaluate each of the 11 roles separately. Share a model when it meets the criteria for each job. The seven-role startup assignment plan above is unchanged.

[OMP's fallback rules](https://github.com/can1357/oh-my-pi/blob/v19.5.1/packages/coding-agent/src/config/model-resolver.ts#L1325-L1354) give you a starting point for sharing. When unset, `@tiny` and `@widget` fall back to `@smol`, and `@memory` falls back to `@tiny`. An unset `@advisor` uses an explicitly configured `@slow` or, if `@slow` is unset, OMP's built-in slow priority list. It does not inherit the primary model through an unset `@slow`. These are OMP fallbacks, not plugin aliases or guarantees that two roles will use the same model.

A good title writer may [retain small talk or lose a correction](https://github.com/can1357/oh-my-pi/blob/v19.5.1/docs/local-models.md#L155-L181). If it keeps both ports after “Use port 8000, correction: 8080,” keep it for `@tiny` but choose another model for `@memory`. Only `8080` is current. `@memory` does not control every memory backend, retrieval, or embeddings.

A strong solver may miss its own assumptions in review. If it does, choose `@advisor` separately from the primary model.

## Preview roles today

From this checkout, launch OMP with the extension explicitly loaded:

```sh
omp --extension ./src/index.ts
```

In the OMP session, run `/frontier-roles preview` to see all 11 chat roles. The command shows the explicit setting, the model resolved by OMP's role resolver, and the proposed route for each role. It explains the choice or why no route qualifies. Individual features can apply additional fallbacks at runtime. The preview does not assign roles, change settings, or check quota.

To compare proposals from one provider, run `/frontier-roles preview openai`, replacing `openai` with the exact, case-sensitive OMP provider ID. Only that provider's available routes contribute to the chart metrics and proposals. If none qualify, the preview does not propose a route from another provider. Explicit settings and native effective models still reflect the current session.

The policy filters routes for role eligibility before computing each price–intelligence frontier. For `@vision` proposals, the route must also be able to send image input. This extra check does not change the native role resolution shown in the preview. Exact frontier ties stay in the results.

Without a price ceiling, `@smol` proposes the lower middle, and `@default` and `@task` propose the upper middle on their own eligible frontiers. The preview merges price steps whose intelligence gain per extra dollar stays flat or rises, then takes the first two interior points where that gain drops by at least half. One clear break serves as both bands. With no clear break or fewer than three distinct qualifying points, the preview explains why and uses the ordinary ranking.

An explicit price ceiling, including zero, skips automatic bands for that role and uses the ordinary ranking within the ceiling. The `@smol` intelligence floor applies before either method. The other eight roles always use their ordinary rankings. The preview also uses these rankings to break ties at a selected price and intelligence coordinate.

| Role | Ordinary ranking, in order |
| --- | --- |
| `@default`, `@task` | Higher intelligence, higher throughput, lower price |
| `@smol`, `@tiny` | Higher throughput, lower price, higher intelligence |
| `@slow`, `@vision`, `@plan`, `@commit`, `@memory`, `@advisor` | Higher intelligence, lower price, higher throughput |
| `@widget` | Lower price, higher intelligence, higher throughput |

Throughput is output tokens per second, not task latency. Unknown throughput ranks after measured throughput when the policy compares speed. A stable route selector order breaks remaining ties.

### Preview policy settings

Set these environment variables before launching OMP. Limits are inclusive and must be finite, nonnegative numbers. An unset variable leaves that limit unbounded.

- `OMP_FRONTIER_<ROLE>_MAX_PRICE` sets the price ceiling in blended USD per million tokens. Use the uppercase role name without `@`, for example `OMP_FRONTIER_VISION_MAX_PRICE` for `@vision`.
- `OMP_FRONTIER_SMOL_MIN_INTELLIGENCE` sets the `@smol` intelligence floor in the model picker's chart units.

The chart uses blended list prices, not per-route billing, your effective subscription cost, discounts, or remaining quota. Models without cost or intelligence data on the chart cannot appear in the preview. The extension targets OMP `19.5.1` and uses internal model picker APIs, so other OMP versions may be incompatible.

### Why use changes in gain per dollar?

The [frozen comparison](test/frontier.test.ts) uses OpenAI, Anthropic, and Google examples from the public [Stencil feed](https://catalog.stencil.so/models.json.zstd), sampled on 2026-12-15. It uses `int` and blended USD/M calculated as `(3 × base input price + base output price) / 4`. The mixed case pools all three providers before filtering for the frontier. These examples are not billing data or an installed session's inventory. [OMP 19.5.1's chart](https://github.com/can1357/oh-my-pi/blob/v19.5.1/packages/coding-agent/src/modes/view-model/overlays/model-frontier.ts) uses effective costs, requires positive finite blended prices and finite intelligence, and folds routes. The preview uses that chart, not the feed.

The comparison tests both methods on the same inputs. The fractional method uses the highest-intelligence point's price (the cheaper point if intelligence ties) and picks the highest-intelligence candidate at or below one-eighth and one-quarter of that price. Each changed case starts from its original sample.

| Case | Marginal lower / upper (USD/M) | Fractional lower / upper (USD/M) |
| --- | --- | --- |
| OpenAI | 2 / 4 | 2 / 4 |
| Anthropic | 4 / 4 | 0.2 / 4 |
| Google | 3 / 3 | none / 1.5 |
| Mixed | 2 / 6 | 2 / 4 |
| OpenAI, reprice $16 to $12 | 2 / 4 | 0.2 / 2 |
| Mixed, reprice all $16 points to $12 | 2 / 6 | 0.2 / 3 |
| OpenAI, remove the $2 point | 4 / 4 | 0.2 / 4 |
| Mixed, remove the $2 point | 6 / 6 | 0.2 / 4 |
| OpenAI, add ($160, 65 intelligence) | 2 / 4 | 16 / 16 |
| Mixed, add ($160, 65 intelligence) | 2 / 6 | 16 / 16 |
| Anthropic, add ($160, 65 intelligence) | 4 / 16 | 16 / 16 |

The fractional caps find two interior choices on the original OpenAI and mixed frontiers, but they sometimes pick the cheapest endpoint or leave a slot empty. Adding the $160 point makes both caps pick the same $16 point. The marginal bands keep both OpenAI and mixed picks when the top price changes or the $160 point is added. Removing the $2 point leaves one clear break in each, and removing the $160 addition restores the original picks for all three affected samples.

The halving rule is a heuristic. It can miss gradual declines or change when a slope is close to the cutoff or when interior points change. A new extreme can also reveal a second break, as in the Anthropic example. The sample shows how the policies respond to these changes, not a historical trend or which model performs best on a task.

## Local checks

Use Node.js `22.18.0` or later. No dependencies need to be installed.

```sh
npm run check
npm test
```

`npm run check` checks the syntax of both TypeScript source files. `npm test` runs the frontier policy and preview command tests with Node's native TypeScript stripping.

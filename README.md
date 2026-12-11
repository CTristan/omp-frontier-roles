# OMP Frontier Roles

Preview the cost and intelligence trade-offs for `@smol`, `@default`, `@slow`, and `@plan` using OMP's model picker. The preview never applies role overrides, writes settings, or probes quota.

## Preview roles

From this checkout, launch OMP with the extension explicitly loaded:

```sh
omp --extension ./src/index.ts
```

In the OMP session, run `/frontier-roles preview`. For each role, the command reports whether the role is explicitly configured or left to OMP's native resolution. It also lists eligible points from the model picker's `All` chart, filtering for role eligibility before computing the Pareto frontier. Lower list price and higher intelligence are better; exact ties stay in the results. Speed is descriptive and does not affect eligibility or the frontier.

The chart uses list prices, not your effective subscription cost, discounts, or remaining quota. Models without cost or intelligence data on the chart cannot appear in the preview. The extension targets OMP `19.5.1` and uses internal model picker APIs, so other OMP versions may be incompatible.

## Local checks

Use Node.js `22.18.0` or later. No dependencies need to be installed.

```sh
npm run check
npm test
```

`npm run check` checks the syntax of both TypeScript source files. `npm test` runs the frontier unit tests with Node's native TypeScript stripping.

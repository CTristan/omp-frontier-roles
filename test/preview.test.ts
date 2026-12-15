import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import type { Role } from "../src/frontier.ts";
import { registerFrontierRoles } from "../src/index.ts";

type Pi = Parameters<typeof registerFrontierRoles>[0];
type LoadHost = Parameters<typeof registerFrontierRoles>[1];
type Handler = Parameters<Pi["registerCommand"]>[1]["handler"];

const goSelector = "opencode-go/shared";
const openaiSelector = "openai/shared";
const allHeading = "Frontier roles preview (OMP model picker: All)";
const sessionComparisons = "Explicit settings and native effective models are from the current session.";
const expectedRoles = ["default", "smol", "slow", "vision", "plan", "commit", "tiny", "memory", "task", "advisor", "widget"] as const;
const noEligibleRoute = "  Reason: No chart points with price and intelligence have an eligible route.";
const noProposal = "  Proposed route: (none)";

beforeEach((t) => {
  const original = Object.entries(process.env).filter(([key]) => key.startsWith("OMP_FRONTIER_"));
  for (const [key] of original) delete process.env[key];
  t.after(() => {
    for (const key of Object.keys(process.env)) {
      if (key.startsWith("OMP_FRONTIER_")) delete process.env[key];
    }
    for (const [key, value] of original) {
      if (value !== undefined) process.env[key] = value;
    }
  });
});

interface Model {
  provider: string;
  id: string;
}

interface Row {
  provider: string;
  selector: string;
  model: Model;
  x: number;
  y: number;
  size: number;
}

/** Construct one scored route for the logical model shared by both providers. */
function row(provider: string, x: number, y: number, size: number): Row {
  return { provider, selector: `${provider}/shared`, model: { provider, id: "shared" }, x, y, size };
}

const goRow = row("opencode-go", 1, 60, 100);
const openaiRow = row("openai", 4, 50, 20);

interface FixtureOptions {
  availableItems?: readonly Row[];
  accepts?: (role: Role, model: Model) => boolean;
  sendsImageInputOnWire?: (model: Model) => boolean;
  registryError?: string;
  discoveryError?: Error;
  chart?: "empty" | Error;
}

/** Capture the registered command with a read-only stand-in for OMP's picker and resolver. */
function previewFixture(options: FixtureOptions = {}) {
  const availableItems = options.availableItems ?? [goRow, openaiRow];
  const scope = {
    availableItems,
    catalogModels: [...availableItems.map(({ model }) => model), { provider: "catalog-only", id: "locked" }],
    error: options.registryError,
    roles: {},
  };
  const settings = Object.freeze({ getModelRole: (role: Role) => role === "default" ? goSelector : undefined });
  const host = {
    createModelBrowserSource: () => ({
      getRoleInfo: (role: Role) => ({ accepts: (model: Model) => options.accepts?.(role, model) ?? true }),
    }),
    buildSessionModelScope: () => scope,
    /** Fold the shared point from the first input's metrics and every input selector. */
    frontierChart(items: readonly Row[]) {
      if (options.chart instanceof Error) throw options.chart;
      const first = options.chart === "empty" ? undefined : items[0];
      if (!first) return { points: [], routes: new Map() };
      const { model: { id }, x, y, size } = first;
      return { points: [{ id, label: id, x, y, size }], routes: new Map([[id, items.map(({ selector }) => selector)]]) };
    },
    /** Resolve natively from the accepted model pool in registry order. */
    resolveRoleChain(_role: Role, _settings: typeof settings, pool: readonly Model[]) {
      const model = pool[0];
      return model ? [{ model }] : [];
    },
    formatModelStringWithRouting: ({ provider, id }: Model) => `${provider}/${id}`,
    cfgRetryUsageAwareFallback: { id: "retryUsageAwareFallback", get: () => false },
    serviceTierForModel: () => undefined,
    sendsImageInputOnWire: options.sendsImageInputOnWire ?? (() => true),
  };
  let handler: Handler | undefined;
  const pi = {
    pi: { settings },
    getServiceTiers: () => ({}),
    registerCommand(name: string, command: { handler: Handler }) {
      if (name === "frontier-roles") handler = command.handler;
    },
  };
  registerFrontierRoles(pi as unknown as Pi, (async () => host) as unknown as LoadHost);

  return {
    /** Run one command and return its single UI notification. */
    async preview(args = "preview") {
      assert.ok(handler, "frontier-roles was not registered");
      const notifications: { message: string; level: string | undefined }[] = [];
      const ctx = {
        modelRegistry: {
          /** Return canonical spelling even when the discovery lookup is case-insensitive. */
          getDiscoveryProviderId(id: string) {
            if (options.discoveryError) throw options.discoveryError;
            return id.toLowerCase() === "discovery-only" ? "discovery-only" : undefined;
          },
        },
        ui: { notify: (message: string, level?: string) => notifications.push({ message, level }) },
      };
      await handler(args, ctx as unknown as Parameters<Handler>[1]);
      assert.equal(notifications.length, 1);
      return notifications[0]!;
    },
  };
}

/** Separate the header from the ordered display blocks, retaining each role's lines. */
function splitPreview(message: string) {
  const [header = "", ...blocks] = message.split("\n\n");
  return { header, blocks: blocks.map((block) => block.split("\n")) };
}

/** Describe the expected session-wide lines independently of the proposal. */
function comparison(role: Role, native = goSelector) {
  return [
    `@${role}`,
    `  Explicit setting: ${role === "default" ? goSelector : "(unset)"}`,
    `  Native effective model: ${native}`,
  ];
}

/** Get a specific role's display to check behavior that varies by role. */
function roleBlock(blocks: readonly string[][], role: Role) {
  const block = blocks.find(([name]) => name === `@${role}`);
  assert.ok(block, `Missing @${role} block`);
  return block;
}

/** Compare candidate display without pinning the ranking explanation on successful picks. */
function withoutReasons(blocks: readonly string[][]) {
  return blocks.map((block) => block.filter((line) => !line.startsWith("  Reason: ")));
}

test("unfiltered preview reports all eleven roles and both routes from the All chart", async () => {
  const { message, level } = await previewFixture().preview();
  const { header, blocks } = splitPreview(message);

  assert.equal(level, "info");
  assert.equal(header.split("\n", 1)[0], allHeading);
  assert.deepEqual(withoutReasons(blocks), expectedRoles.map((role) => [
    ...comparison(role),
    `  Proposed route: ${openaiSelector}`,
    "  Eligible frontier candidates (before policy limits):",
    "  - shared: $1/M · Intelligence 60 · Throughput: 100 tokens per second",
    `    Eligible routes: ${goSelector}, ${openaiSelector}`,
  ]));
});

test("provider previews fold only that provider's routes and preserve all eleven session comparisons", async () => {
  const { preview } = previewFixture();
  const unfiltered = await preview();
  const { blocks: allBlocks } = splitPreview(unfiltered.message);
  assert.equal(allBlocks.length, expectedRoles.length);

  for (const { args, provider, selector, metrics } of [
    {
      args: " \tpreview\n  openai \t",
      provider: "openai",
      selector: openaiSelector,
      metrics: "$4/M · Intelligence 50 · Throughput: 20 tokens per second",
    },
    {
      args: "preview opencode-go",
      provider: "opencode-go",
      selector: goSelector,
      metrics: "$1/M · Intelligence 60 · Throughput: 100 tokens per second",
    },
  ]) {
    const { level, message } = await preview(args);
    const { header, blocks } = splitPreview(message);
    assert.equal(level, "info");
    assert.deepEqual(header.split("\n").slice(0, 2), [
      `Frontier roles preview (proposals only: ${provider})`,
      sessionComparisons,
    ]);
    assert.deepEqual(withoutReasons(blocks), allBlocks.map((block) => [
      ...block.slice(0, 3),
      `  Proposed route: ${selector}`,
      "  Eligible frontier candidates (before policy limits):",
      `  - shared: ${metrics}`,
      `    Eligible routes: ${selector}`,
    ]));
  }

  assert.deepEqual(await preview(), unfiltered);
});

test("a filtered proposal cannot fall back after role or wire-vision rejection", async () => {
  const { preview } = previewFixture({
    availableItems: [openaiRow, goRow],
    accepts: (role, model) => role !== "plan" || model.provider !== "openai",
    sendsImageInputOnWire: (model) => model.provider !== "openai",
  });
  const { blocks: allBlocks } = splitPreview((await preview()).message);
  for (const role of ["plan", "vision"] as const) {
    assert.equal(roleBlock(allBlocks, role)[3], `  Proposed route: ${goSelector}`);
  }

  const { blocks } = splitPreview((await preview("preview openai")).message);
  assert.deepEqual(roleBlock(blocks, "plan"), [...comparison("plan"), noProposal, noEligibleRoute]);
  assert.deepEqual(roleBlock(blocks, "vision"), [...comparison("vision", openaiSelector), noProposal, noEligibleRoute]);
  assert.equal(roleBlock(blocks, "default")[3], `  Proposed route: ${openaiSelector}`);
});

test("an available provider with no scored points has no eligible routes, not a chart failure", async () => {
  const { message } = await previewFixture({ chart: "empty" }).preview("preview openai");
  const { header, blocks } = splitPreview(message);

  assert.doesNotMatch(header, /unavailable|No available routes/);
  assert.deepEqual(blocks, expectedRoles.map((role) => [...comparison(role), noProposal, noEligibleRoute]));
});

test("the plan price ceiling rejects the selected provider without falling back or hiding its candidate", async () => {
  process.env.OMP_FRONTIER_PLAN_MAX_PRICE = "2";
  const { preview } = previewFixture();
  const { blocks } = splitPreview((await preview("preview openai")).message);
  assert.deepEqual(roleBlock(blocks, "plan"), [
    ...comparison("plan"),
    noProposal,
    "  Reason: No eligible frontier point meets the blended list price ceiling (2 USD/M).",
    "  Eligible frontier candidates (before policy limits):",
    "  - shared: $4/M · Intelligence 50 · Throughput: 20 tokens per second",
    `    Eligible routes: ${openaiSelector}`,
  ]);

  const { blocks: goBlocks } = splitPreview((await preview("preview opencode-go")).message);
  assert.equal(roleBlock(goBlocks, "plan")[3], `  Proposed route: ${goSelector}`);
});

test("malformed commands report usage before evaluating the preview policy", async () => {
  process.env.OMP_FRONTIER_PLAN_MAX_PRICE = "invalid";
  const { preview } = previewFixture();

  for (const args of ["preview openai extra", "", " \t\n ", "apply openai", "Preview openai"]) {
    assert.deepEqual(await preview(args), {
      message: "Usage: /frontier-roles preview [provider-id]",
      level: "info",
    }, JSON.stringify(args));
  }
});

test("provider IDs are literal and only exact catalog or discovery IDs count as known", async () => {
  const { preview } = previewFixture();

  for (const { provider, diagnostic } of [
    ...["open", "openai/shared", "OpenAI", "Discovery-Only", "unknown-provider"].map((provider) => ({
      provider,
      diagnostic: `Unknown provider in this session: ${provider}. Use an exact OMP provider ID.`,
    })),
    ...["catalog-only", "discovery-only"].map((provider) => ({
      provider,
      diagnostic: `No available routes for provider ${provider}.`,
    })),
  ]) {
    const { message, level } = await preview(`preview ${provider}`);
    const { header, blocks } = splitPreview(message);
    assert.equal(level, "info");
    assert.equal(header.split("\n").filter((line) => line === diagnostic).length, 1, provider);
    assert.deepEqual(blocks, expectedRoles.map((role) => [...comparison(role), noProposal]), provider);
  }
});

test("a partial registry error preserves matching proposals but makes a missing provider inconclusive", async () => {
  const { preview } = previewFixture({ registryError: "some models could not be loaded" });
  const matched = splitPreview((await preview("preview openai")).message);
  assert.ok(matched.header.split("\n").includes("Model registry: some models could not be loaded"));
  assert.deepEqual(withoutReasons(matched.blocks), expectedRoles.map((role) => [
    ...comparison(role),
    `  Proposed route: ${openaiSelector}`,
    "  Eligible frontier candidates (before policy limits):",
    "  - shared: $4/M · Intelligence 50 · Throughput: 20 tokens per second",
    `    Eligible routes: ${openaiSelector}`,
  ]));

  const missing = splitPreview((await preview("preview unknown-provider")).message);
  assert.ok(missing.header.split("\n").includes("Model registry: some models could not be loaded"));
  assert.ok(missing.header.split("\n").includes(
    "Cannot determine availability for provider unknown-provider because the model registry reported an error.",
  ));
  assert.doesNotMatch(missing.header, /Unknown provider|No available routes/);
  assert.deepEqual(missing.blocks, expectedRoles.map((role) => [...comparison(role), noProposal]));
});

test("total registry and discovery lookup errors leave both resolution and proposals unavailable", async () => {
  const cases: { options: FixtureOptions; diagnostic: string }[] = [
    {
      options: { availableItems: [], registryError: "registry offline" },
      diagnostic: "Model registry: registry offline",
    },
    {
      options: { discoveryError: new Error("discovery lookup failed") },
      diagnostic: "Model registry unavailable: discovery lookup failed",
    },
  ];
  for (const { options, diagnostic } of cases) {
    const { message } = await previewFixture(options).preview("preview unknown-provider");
    const { header, blocks } = splitPreview(message);
    assert.ok(header.split("\n").includes(diagnostic));
    assert.doesNotMatch(header, /Unknown provider|Cannot determine availability|Model frontier chart unavailable/);
    assert.deepEqual(blocks, expectedRoles.map((role) => [
      ...comparison(role, "(unavailable)"),
      `${noProposal} — model registry unavailable.`,
    ]));
  }
});

test("a thrown chart error preserves comparisons and reports only the chart as unavailable", async () => {
  const { message } = await previewFixture({ chart: new Error("cannot fold points") }).preview("preview openai");
  const { header, blocks } = splitPreview(message);

  assert.ok(header.split("\n").includes("Model frontier chart unavailable: cannot fold points"));
  assert.doesNotMatch(header, /Model registry unavailable|Unknown provider/);
  assert.deepEqual(blocks, expectedRoles.map((role) => [
    ...comparison(role),
    `${noProposal} — model frontier chart unavailable.`,
  ]));
});

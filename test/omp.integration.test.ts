import assert from "node:assert/strict";
import { spawn, type SpawnOptionsWithoutStdio } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { SessionSnapshot } from "./fixtures/session-probe.ts";

const extension = fileURLToPath(new URL("../src/index.ts", import.meta.url));
const probe = fileURLToPath(new URL("./fixtures/session-probe.ts", import.meta.url));
const probeCommand = "frontier-roles-test-snapshot";
const coreRoles = ["smol", "default", "slow", "plan"] as const;
const initial = "frontier-test/initial";
const alternate = "frontier-test/alternate";
const fallbackChains = { smol: [alternate] };
const endpoint = "http://127.0.0.1:1/v1";

interface RpcFrame {
  type: string;
  id?: string;
  success?: boolean;
  data?: unknown;
  error?: unknown;
  method?: string;
  message?: string;
  agentInvoked?: boolean;
  status?: string;
}

interface Rpc {
  request<T>(type: string, fields?: Record<string, unknown>): Promise<T>;
  slash(name: string, args?: string): Promise<string[]>;
  notifications: string[];
}

/** Exchange one request at a time, including completion of local-only slash commands. */
async function withRpc(args: string[], options: SpawnOptionsWithoutStdio, run: (rpc: Rpc) => Promise<void>): Promise<void> {
  const child = spawn("omp", args, { ...options, timeout: 15_000, killSignal: "SIGKILL" });
  const { promise: exited, resolve: resolveExit } = Promise.withResolvers<number | null>();
  child.once("close", resolveExit);
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })[Symbol.asyncIterator]();
  const notifications: string[] = [];
  let stderr = "";
  let transportError: Error | undefined;
  let sequence = 0;
  child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
  child.on("error", error => { transportError = error; });
  child.stdin.on("error", error => { transportError = error; });

  /** Read and observe a frame, including failures not tied to a specific request. */
  async function receive(): Promise<RpcFrame | undefined> {
    const line = await lines.next();
    if (line.done) return undefined;
    const frame = JSON.parse(line.value) as RpcFrame;
    assert.notEqual(frame.type, "agent_start", "the integration test must never invoke a model");
    assert.notEqual(frame.type, "extension_error", JSON.stringify(frame));
    if (frame.type === "extension_ui_request" && frame.method === "notify" && frame.message !== undefined) {
      notifications.push(frame.message);
    }
    return frame;
  }

  /** Consume frames until an expected response arrives or OMP exits. */
  async function waitFor(accept: (frame: RpcFrame) => boolean): Promise<void> {
    for (;;) {
      const frame = await receive();
      assert.ok(frame, transportError?.message ?? `OMP RPC closed (${child.exitCode ?? child.signalCode}): ${stderr}`);
      if (accept(frame)) return;
    }
  }

  /** Send an RPC request and wait for its response and any local prompt result. */
  async function request<T>(type: string, fields: Record<string, unknown> = {}): Promise<T> {
    const id = String(++sequence);
    child.stdin.write(`${JSON.stringify({ ...fields, type, id })}\n`);
    let response: RpcFrame | undefined;
    let result: RpcFrame | undefined;
    await waitFor(frame => {
      if (frame.id !== id) return false;
      if (frame.type === "response") response = frame;
      if (frame.type === "prompt_result") result = frame;
      if (!response) return false;
      const invoked = (response.data as { agentInvoked?: boolean } | undefined)?.agentInvoked;
      assert.notEqual(invoked, true, `${type} invoked a model`);
      return type !== "prompt" || !response.success || invoked === false || result !== undefined;
    });
    assert.ok(response?.success, `${type}: ${JSON.stringify(response?.error)}\n${stderr}`);
    if (result) {
      assert.equal(result.agentInvoked, false);
      assert.equal(result.status, "completed", `${type}: ${JSON.stringify(result.error)}`);
    }
    return response.data as T;
  }

  /** Send only verified extension commands; an unknown slash prompt could reach a provider. */
  async function slash(name: string, args = ""): Promise<string[]> {
    const { commands } = await request<{ commands: { name: string }[] }>("get_available_commands");
    assert.ok(commands.some(command => command.name === name), `/${name} is not registered\n${stderr}`);
    const start = notifications.length;
    await request("prompt", { message: args ? `/${name} ${args}` : `/${name}` });
    return notifications.slice(start);
  }

  try {
    await waitFor(frame => frame.type === "ready");
    await run({ request, slash, notifications });
    child.stdin.end();
    while (await receive()) { /* Drain the JSONL transport through EOF. */ }
    assert.equal(await exited, 0, stderr);
  } finally {
    child.kill("SIGKILL");
    await exited;
  }
}

interface FixtureOptions {
  assign?: boolean;
  globalRoles?: Record<string, string>;
  projectRoles?: Record<string, string>;
  presetRoles?: Record<string, string>;
  overlayRoles?: Record<string, string | null>;
  plan?: string;
  smolFloor?: string;
  editGlobal?: boolean;
}

/** Launch the installed binary without reading user credentials, config, or extensions. */
async function withOmp(options: FixtureOptions, run: (rpc: Rpc) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "omp-frontier-roles-"));
  try {
    const home = join(root, "home");
    const agentDir = join(home, ".omp", "agent");
    const cwd = join(root, "project");
    const projectDir = join(cwd, ".omp");
    await Promise.all([mkdir(agentDir, { recursive: true }), mkdir(projectDir, { recursive: true })]);

    const global = join(agentDir, "config.yml");
    const overlay = join(root, "overlay.yml");
    const files: [string, object][] = [
      [global, {
        modelRoles: { advisor: alternate, ...options.globalRoles },
        modelPresets: options.presetRoles ? { integration: { modelRoles: options.presetRoles } } : {},
        disabledProviders: ["apple", "ollama", "llama.cpp", "lm-studio"],
        retry: { usageAwareFallback: false, fallbackChains },
      }],
      [join(projectDir, "config.yml"), { modelRoles: options.projectRoles ?? {} }],
      [join(agentDir, "models.yml"), { providers: {
        // Real bundled OpenAI chart data; only the transport and credential mode are overridden.
        openai: { baseUrl: endpoint, auth: "none" },
        "frontier-test": {
          baseUrl: endpoint, auth: "none", type: "vllm",
          models: [{ id: "initial" }, { id: "alternate" }],
        },
      } }],
    ];
    if (options.overlayRoles) files.push([overlay, { modelRoles: options.overlayRoles }]);
    const inputs = new Map(files.map(([path, value]) => [path, Buffer.from(`${JSON.stringify(value, null, 2)}\n`)]));
    await Promise.all(Array.from(inputs, ([path, bytes]) => writeFile(path, bytes)));

    // --models pins native startup to the unscored fixture without setting @default.
    const args = ["--mode", "rpc", "--no-extensions", "--no-session", "--models", initial,
      "--extension", extension, "--extension", probe];
    if (options.presetRoles) args.push("--preset", "integration");
    if (options.overlayRoles) args.push("--config", overlay);
    if (options.plan) args.push("--plan", options.plan);
    await withRpc(args, { cwd, env: {
      PATH: process.env.PATH,
      HOME: home,
      USERPROFILE: home,
      PI_CONFIG_DIR: ".omp",
      PI_CODING_AGENT_DIR: agentDir,
      OMP_FRONTIER_ASSIGN_ON_START: options.assign ? "1" : undefined,
      OMP_FRONTIER_SMOL_MIN_INTELLIGENCE: options.smolFloor,
    } }, run);

    for (const [path, bytes] of inputs) {
      if (options.editGlobal && path === global) continue;
      assert.deepEqual(await readFile(path), bytes, `OMP rewrote ${path}`);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** Take a snapshot of the native role mappings and resolution, not the plugin's report. */
async function snapshot(rpc: Rpc, edit?: string): Promise<SessionSnapshot> {
  const messages = await rpc.slash(probeCommand, edit);
  const report = messages.find(message => message.startsWith(`${probeCommand} `));
  assert.ok(report, `missing session snapshot: ${messages.join("\n")}`);
  return JSON.parse(report.slice(probeCommand.length + 1)) as SessionSnapshot;
}

/** Check explicit role ownership without conflating it with native fallback resolution. */
function expectRole(state: SessionSnapshot, role: keyof SessionSnapshot["roles"], value: string | null, source: string): void {
  assert.equal(state.roles[role].value, value, `@${role} mapping`);
  assert.equal(state.roles[role].source, source, `@${role} provenance`);
}

test("startup is opt-in; picks match preview and do not switch the active model", async () => {
  const proposed = new Map<string, string>();
  await withOmp({}, async rpc => {
    const state = await snapshot(rpc);
    assert.equal(state.active, initial);
    for (const role of coreRoles) expectRole(state, role, null, "default");
    const messages = await rpc.slash("frontier-roles", "preview");
    const preview = messages.find(message => message.startsWith("Frontier roles preview"));
    assert.ok(preview, `missing frontier preview: ${messages.join("\n")}`);
    for (const match of preview.matchAll(/^@(\w+)\n(?:[^\n]+\n)*?  Proposed route: (.+)$/gm)) {
      proposed.set(match[1]!, match[2]!);
    }
    for (const role of coreRoles) {
      assert.match(proposed.get(role) ?? "", /^openai\//, `@${role} needs a real bundled chart candidate`);
    }
  });

  await withOmp({ assign: true }, async rpc => {
    const state = await snapshot(rpc);
    assert.equal(state.active, initial);
    for (const role of coreRoles) {
      const route = proposed.get(role)!;
      expectRole(state, role, route, "runtime");
      assert.equal(state.roles[role].chain[0], route, `native @${role} primary`);
    }
    expectRole(state, "advisor", alternate, "global");
    expectRole(state, "commit", null, "default");
    assert.deepEqual(state.fallbackChains, fallbackChains);
    assert.equal(state.usageAwareFallback, false);
  });
});

test("a role with no qualifying pick keeps native fallback and existing settings win", async () => {
  await withOmp({
    assign: true,
    globalRoles: { default: initial, slow: initial, plan: initial },
    projectRoles: { slow: alternate },
    plan: alternate,
    smolFloor: "1000000",
  }, async rpc => {
    const state = await snapshot(rpc);
    expectRole(state, "default", initial, "global");
    expectRole(state, "slow", alternate, "project");
    expectRole(state, "plan", alternate, "runtime");
    expectRole(state, "smol", null, "default");
    assert.deepEqual(state.roles.smol.chain, [initial, alternate]);
    assert.match(rpc.notifications.join("\n"), /intelligence floor/i);
    assert.equal(state.active, initial);
  });
});

test("a launch preset and config overlay can deliberately leave roles unset", async () => {
  await withOmp({
    assign: true,
    globalRoles: { slow: initial },
    presetRoles: { smol: alternate },
    overlayRoles: { plan: null },
  }, async rpc => {
    const state = await snapshot(rpc);
    expectRole(state, "smol", alternate, "runtime");
    expectRole(state, "slow", null, "runtime");
    expectRole(state, "plan", null, "overlay");
    assert.match(state.roles.default.value ?? "", /^openai\//);
    assert.equal(state.roles.default.source, "runtime");
    assert.equal(state.active, initial);
  });
});

test("native edits replace or clear startup picks, and a saved edit survives a new conversation", async () => {
  await withOmp({ assign: true, editGlobal: true }, async rpc => {
    const before = await snapshot(rpc);
    assert.match(before.roles.smol.value ?? "", /^openai\//);
    assert.match(before.roles.slow.value ?? "", /^openai\//);

    const edited = await snapshot(rpc, alternate);
    assert.equal(edited.roles.smol.value, alternate);
    assert.equal(edited.roles.slow.value, null);
    assert.equal(edited.roles.smol.global, alternate);
    for (const role of ["default", "slow", "plan"] as const) assert.equal(edited.roles[role].global, null);

    const { cancelled } = await rpc.request<{ cancelled: boolean }>("new_session");
    assert.equal(cancelled, false);
    const after = await snapshot(rpc);
    assert.notEqual(after.id, before.id);
    assert.equal(after.roles.smol.value, alternate);
    assert.equal(after.roles.smol.chain[0], alternate);
    assert.equal(after.active, initial);
  });
});

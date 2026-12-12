import type { ExtensionAPI, ExtensionContext, Settings } from "@oh-my-pi/pi-coding-agent";
import type { cfgModelRoles as ompModelRoles } from "@oh-my-pi/pi-coding-agent/config/model-settings";
import type { SessionModelScope } from "@oh-my-pi/pi-coding-agent/modes/view-model/overlays/model-browser";
import type { FrontierChart } from "@oh-my-pi/pi-coding-agent/modes/view-model/overlays/model-frontier";
import type { ModelHubSource } from "@oh-my-pi/pi-coding-agent/modes/view-model/overlays/model-hub";
import {
  chooseFrontierRoute,
  eligibleFrontier,
  type FrontierPoint,
  type PreviewPolicy,
  readPreviewPolicy,
  type Role,
  ROLES,
} from "./frontier.ts";

const startupHostVersion = "19.5.1";
const metrics = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 8, useGrouping: false });
const speed = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1, useGrouping: false });

/** Extract a diagnostic message from a policy or host failure. */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Read the settings scoped to this extension handler, not the process-wide proxy. */
async function getSessionSettings(): Promise<Settings> {
  // Older hosts may not expose these internals; importing them at load time would disable the extension.
  const { findScopedSettings } = await import("@oh-my-pi/pi-coding-agent/config/settings");
  const settings = typeof findScopedSettings === "function" ? findScopedSettings() : undefined;
  if (typeof settings?.getModelRole !== "function") {
    throw new Error("The session settings API is unavailable.");
  }
  return settings;
}

/** Open the picker against the actual session's settings and service tiers. */
async function openPicker(pi: ExtensionAPI, settings: Settings) {
  // Load optional host internals here so incompatible versions can still load the extension.
  const [chart, browser, browserSource, modelControls] = await Promise.all([
    import("@oh-my-pi/pi-coding-agent/modes/view-model/overlays/model-frontier"),
    import("@oh-my-pi/pi-coding-agent/modes/view-model/overlays/model-browser"),
    import("@oh-my-pi/pi-coding-agent/modes/model-browser-source"),
    import("@oh-my-pi/pi-coding-agent/session/model-controls"),
  ]);
  const { frontierChart } = chart;
  const { buildSessionModelScope } = browser;
  const { createModelBrowserSource } = browserSource;
  const { serviceTierForModel } = modelControls;
  if (
    typeof frontierChart !== "function" ||
    typeof buildSessionModelScope !== "function" ||
    typeof createModelBrowserSource !== "function" ||
    typeof serviceTierForModel !== "function"
  ) {
    throw new Error("A required model picker export is missing.");
  }
  // Chart performance rows use the tier a request would send, not the configured default.
  const tiers = pi.getServiceTiers();
  const source = createModelBrowserSource(settings, model => serviceTierForModel(settings, model, tiers));
  return { source, frontierChart, buildSessionModelScope };
}

type PickerModel = SessionModelScope["availableItems"][number]["model"];
type ModelRolesSetting = typeof ompModelRoles;

/** Collect eligible route selectors and, for preview, the matching native resolver pool. */
function collectEligible(
  role: Role,
  source: ModelHubSource,
  scope: SessionModelScope,
  selectors: Set<string> | undefined,
  pool?: PickerModel[],
): void {
  const info = source.getRoleInfo(role);
  for (const row of scope.availableItems) {
    if (!info.accepts(row.model)) continue;
    selectors?.add(row.selector);
    pool?.push(row.model);
  }
}

/** Apply the same frontier and ranking policy for preview and startup. */
function proposeRole(role: Role, chart: FrontierChart, selectors: Set<string>, policy: PreviewPolicy) {
  // The wire type permits anonymous points, but the host chart always sets an ID and label.
  const points = chart.points as readonly FrontierPoint[];
  const candidates = eligibleFrontier(points, chart.routes, selector => selectors.has(selector));
  return { candidates, proposal: chooseFrontierRoute(role, candidates, policy) };
}

/** Load the read-only diagnostics used by preview but not by startup assignment. */
async function openPreview(pi: ExtensionAPI) {
  const settings = await getSessionSettings();
  // These diagnostics also depend on optional host exports.
  const [picker, resolver, sessionSettings] = await Promise.all([
    openPicker(pi, settings),
    import("@oh-my-pi/pi-coding-agent/config/model-resolver"),
    import("@oh-my-pi/pi-coding-agent/session/settings"),
  ]);
  const { resolveRoleChain, formatModelStringWithRouting } = resolver;
  const { cfgRetryUsageAwareFallback } = sessionSettings;
  if (
    typeof resolveRoleChain !== "function" ||
    typeof formatModelStringWithRouting !== "function" ||
    typeof cfgRetryUsageAwareFallback?.get !== "function"
  ) {
    throw new Error("A required model resolver or settings export is missing.");
  }
  return { settings, ...picker, resolveRoleChain, formatModelStringWithRouting, cfgRetryUsageAwareFallback };
}

/** Treat a role with an explicit null tombstone as owned, even though it has no selector. */
function isUnset(settings: Settings, role: Role): boolean {
  return settings.getModelRoleProvenance(role) === "default" && settings.getModelRole(role) === undefined;
}

/** Drop one runtime entry without replacing the role record or clearing preset ownership metadata. */
function clearRoleOverride(settings: Settings, role: Role, modelRoles: ModelRolesSetting): void {
  const segments = [...modelRoles.segments, role];
  // v19.5.1 clears the exact path. Preserve the record's slot and reader so its listeners see the change.
  const entry = new Proxy(modelRoles, {
    /** Use the leaf path for deletion and the real handle for aggregate reads. */
    get(target, key) {
      if (key === "segments") return segments;
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  settings.clearOverrideValue(entry);
}

/** Track the installed picks until OMP changes them, a config supplies them, or this session ends. */
function ownStartupPicks(settings: Settings, picks: Map<Role, string>, modelRoles: ModelRolesSetting): () => void {
  const listeners: (() => void)[] = [];
  let reconciling = false;

  /** Rebuild notifications are synchronous, including those caused by removing a pick. */
  function reconcile(releaseAll: boolean): void {
    if (reconciling || picks.size === 0) return;
    reconciling = true;
    try {
      const underlying = releaseAll ? undefined : settings.underlyingValue(modelRoles);
      for (const [role, route] of picks) {
        const unchanged = settings.getModelRoleProvenance(role) === "runtime" && modelRoles.get(settings)[role] === route;
        if (!unchanged) {
          picks.delete(role);
        } else if (
          releaseAll ||
          (underlying !== null && typeof underlying === "object" && Object.hasOwn(underlying, role))
        ) {
          clearRoleOverride(settings, role, modelRoles);
          picks.delete(role);
        }
      }
    } finally {
      reconciling = false;
      if (picks.size === 0) {
        while (listeners.length) listeners.pop()!();
      }
    }
  }

  /** Stop observing and release any unchanged picks still owned by this plugin. */
  const release = () => reconcile(true);
  try {
    // An effective-value listener misses a lower-layer edit while the runtime pick masks it.
    for (let scope: Settings | undefined = settings; scope; scope = scope.overlayParent()) {
      listeners.push(scope.onLayersChange(() => reconcile(false)));
    }
    settings.overrideModelRoles(Object.fromEntries(picks));
  } catch (error) {
    release();
    throw error;
  }
  return release;
}

/** Fill eligible gaps once and stop owning the picks when OMP switches to a different session. */
function registerStartupAssignment(pi: ExtensionAPI): void {
  let sessionId: string | undefined;
  let stopped = false;
  let release: (() => void) | undefined;

  /** Release only after a transition reaches the new session, not before a possibly cancelled switch. */
  function stop(): void {
    stopped = true;
    release?.();
    release = undefined;
  }

  /** Reloading the same transcript is not a session boundary. */
  function stopOnSwitch(_event: unknown, ctx: ExtensionContext): void {
    if (ctx.sessionManager.getSessionId() !== sessionId) stop();
  }
  pi.on("session_switch", stopOnSwitch);
  pi.on("session_branch", stopOnSwitch);
  pi.on("session_shutdown", stop);
  pi.on("session_start", async (_event, ctx) => {
    if (stopped || sessionId !== undefined) return;
    sessionId = ctx.sessionManager.getSessionId();
    try {
      if (pi.pi.VERSION !== startupHostVersion) {
        throw new Error(`Startup assignment supports OMP ${startupHostVersion}.`);
      }
      const settings = await getSessionSettings();
      // A mirror would forward the role-record ID rather than our single-entry path.
      if (settings.isMirror) throw new Error("Mirrored session settings cannot release individual runtime roles.");
      if (
        settings.isMirror !== false ||
        typeof settings.getModelRoleProvenance !== "function" ||
        typeof settings.overrideModelRoles !== "function" ||
        typeof settings.onLayersChange !== "function" ||
        typeof settings.overlayParent !== "function" ||
        typeof settings.underlyingValue !== "function" ||
        typeof settings.clearOverrideValue !== "function"
      ) {
        throw new Error("Required runtime role ownership APIs are unavailable.");
      }
      const roles = ROLES.filter(role => isUnset(settings, role));
      if (roles.length === 0) return;

      const policy = readPreviewPolicy(process.env);
      // Only opted-in hosts need the version-specific runtime setting handle.
      const [picker, { cfgModelRoles }] = await Promise.all([
        openPicker(pi, settings),
        import("@oh-my-pi/pi-coding-agent/config/model-settings"),
      ]);
      if (stopped || ctx.sessionManager.getSessionId() !== sessionId) return;
      if (typeof cfgModelRoles?.get !== "function" || cfgModelRoles.segments?.[0] !== "modelRoles") {
        throw new Error("The runtime model role setting is unavailable.");
      }

      const { source, buildSessionModelScope, frontierChart } = picker;
      const scope = buildSessionModelScope(source, ctx.modelRegistry, []);
      if (scope.error && scope.availableItems.length === 0) {
        throw new Error(`Model registry unavailable: ${scope.error}`);
      }
      const chart = frontierChart(scope.availableItems, source, scope.roles);
      const lines: string[] = [];
      if (scope.error) lines.push(`Model registry: ${scope.error}`);
      const picks = new Map<Role, string>();
      for (const role of roles) {
        // The policy and picker modules loaded asynchronously; check for intervening role edits.
        if (!isUnset(settings, role)) continue;
        const selectors = new Set<string>();
        collectEligible(role, source, scope, selectors);
        const { proposal } = proposeRole(role, chart, selectors, policy);
        if (proposal.kind === "pick") {
          picks.set(role, proposal.route);
          lines.push(`@${role}: ${proposal.route}`);
        } else {
          lines.push(`@${role}: ${proposal.reason} Keeping OMP's native selection.`);
        }
      }
      if (picks.size > 0) release = ownStartupPicks(settings, picks, cfgModelRoles);
      if (lines.length > 0) ctx.ui.notify(`Frontier roles at session start:\n${lines.join("\n")}`, "info");
    } catch (error) {
      ctx.ui.notify(`Frontier startup assignment skipped: ${errorMessage(error)} Keeping OMP's native selection.`, "warning");
    }
  });
}

/** Register read-only preview and, when explicitly enabled, startup assignment. */
export default function frontierRoles(pi: ExtensionAPI): void {
  if (process.env.OMP_FRONTIER_ASSIGN_ON_START === "1") registerStartupAssignment(pi);

  pi.registerCommand("frontier-roles", {
    description: "Preview OMP's price and intelligence frontier by role",
    /** Compare the configured and native roles with proposals; never apply them. */
    async handler(args, ctx) {
      if (args.trim() !== "preview") {
        ctx.ui.notify("Usage: /frontier-roles preview", "info");
        return;
      }

      let policy: PreviewPolicy;
      try {
        policy = readPreviewPolicy(process.env);
      } catch (error) {
        ctx.ui.notify(`Invalid frontier preview policy: ${errorMessage(error)}`, "error");
        return;
      }

      const host = await openPreview(pi).catch((error: unknown) => {
        ctx.ui.notify(
          `Frontier preview could not load the OMP host modules. This extension targets OMP ${startupHostVersion}. ${errorMessage(error)}`,
          "error",
        );
        return undefined;
      });
      if (!host) return;

      const {
        settings,
        source,
        frontierChart,
        buildSessionModelScope,
        resolveRoleChain,
        formatModelStringWithRouting,
        cfgRetryUsageAwareFallback,
      } = host;
      const usageAwareFallback = cfgRetryUsageAwareFallback.get(settings);
      const lines = [
        "Frontier roles preview (OMP model picker: All)",
        "Metrics describe folded chart points, not individual routes. Prices are blended list USD per million tokens, not actual route or subscription charges.",
        `OMP usage-aware fallback (${cfgRetryUsageAwareFallback.id}): ${usageAwareFallback ? "enabled" : "disabled"}.`,
        "This preview does not check provider quota or change settings.",
      ];
      let scope: SessionModelScope | undefined;
      let chart: FrontierChart | undefined;
      try {
        const loaded = buildSessionModelScope(source, ctx.modelRegistry, []);
        if (loaded.error) lines.push(`Model registry: ${loaded.error}`);
        if (!loaded.error || loaded.availableItems.length > 0) {
          scope = loaded;
          chart = frontierChart(scope.availableItems, source, scope.roles);
        }
      } catch (error) {
        lines.push(`${scope ? "Model frontier chart" : "Model registry"} unavailable: ${errorMessage(error)}`);
      }

      for (const role of ROLES) {
        const explicit = settings.getModelRole(role);
        lines.push("", `@${role}`, `  Explicit setting: ${explicit ?? "(unset)"}`);
        if (!scope) {
          lines.push(
            "  Native effective model: (unavailable)",
            "  Proposed route: (none) — model registry unavailable.",
          );
          continue;
        }

        const selectors = chart ? new Set<string>() : undefined;
        const pool: PickerModel[] = [];
        collectEligible(role, source, scope, selectors, pool);

        const native = resolveRoleChain(role, settings, pool)[0];
        lines.push(`  Native effective model: ${native ? formatModelStringWithRouting(native.model) : "(unresolved)"}`);
        if (!chart || !selectors) {
          lines.push("  Proposed route: (none) — model frontier chart unavailable.");
          continue;
        }

        const { candidates, proposal } = proposeRole(role, chart, selectors, policy);
        lines.push(
          `  Proposed route: ${proposal.kind === "pick" ? proposal.route : "(none)"}`,
          `  Reason: ${proposal.reason}`,
        );
        if (candidates.length > 0) {
          lines.push("  Eligible frontier candidates (before policy limits):");
          for (const { point, routes } of candidates) {
            const throughput = point.size == null ? "unknown" : `${speed.format(point.size)} tokens per second`;
            lines.push(
              `  - ${point.label}: $${metrics.format(point.x)}/M · Intelligence ${metrics.format(point.y)} · Throughput: ${throughput}`,
              `    Eligible routes: ${routes.join(", ")}`,
            );
          }
        }
      }
      ctx.ui.notify(lines.join("\n"), "info");
    },
  });
}

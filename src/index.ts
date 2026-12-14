import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import type { SessionModelScope } from "@oh-my-pi/pi-coding-agent/modes/view-model/overlays/model-browser";
import type { FrontierChart } from "@oh-my-pi/pi-coding-agent/modes/view-model/overlays/model-frontier";
import {
  chooseFrontierRoute,
  eligibleFrontier,
  type FrontierPoint,
  type PreviewPolicy,
  readPreviewPolicy,
  ROLES,
} from "./frontier.ts";

const metrics = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 8, useGrouping: false });
const speed = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1, useGrouping: false });

/** Extract a diagnostic message from a policy or host failure. */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Load the version-sensitive OMP internals only when the preview runs. */
async function loadHostModules() {
  const [chart, browser, source, resolver, sessionSettings, modelControls, visionGuard] = await Promise.all([
    import("@oh-my-pi/pi-coding-agent/modes/view-model/overlays/model-frontier"),
    import("@oh-my-pi/pi-coding-agent/modes/view-model/overlays/model-browser"),
    import("@oh-my-pi/pi-coding-agent/modes/model-browser-source"),
    import("@oh-my-pi/pi-coding-agent/config/model-resolver"),
    import("@oh-my-pi/pi-coding-agent/session/settings"),
    import("@oh-my-pi/pi-coding-agent/session/model-controls"),
    import("@oh-my-pi/pi-ai/providers/vision-guard"),
  ]);
  const { frontierChart } = chart;
  const { buildSessionModelScope } = browser;
  const { createModelBrowserSource } = source;
  const { resolveRoleChain, formatModelStringWithRouting } = resolver;
  const { cfgRetryUsageAwareFallback } = sessionSettings;
  const { serviceTierForModel } = modelControls;
  const { sendsImageInputOnWire } = visionGuard;
  if (
    typeof frontierChart !== "function" ||
    typeof buildSessionModelScope !== "function" ||
    typeof createModelBrowserSource !== "function" ||
    typeof resolveRoleChain !== "function" ||
    typeof formatModelStringWithRouting !== "function" ||
    typeof cfgRetryUsageAwareFallback?.get !== "function" ||
    typeof serviceTierForModel !== "function" ||
    typeof sendsImageInputOnWire !== "function"
  ) {
    throw new Error("A required model picker, resolver, settings, or vision capability export is missing.");
  }
  return {
    frontierChart,
    buildSessionModelScope,
    createModelBrowserSource,
    resolveRoleChain,
    formatModelStringWithRouting,
    cfgRetryUsageAwareFallback,
    serviceTierForModel,
    sendsImageInputOnWire,
  };
}

/** Register read-only role proposals based on OMP's All chart. */
export default function frontierRoles(pi: ExtensionAPI): void {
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

      const host = await loadHostModules().catch((error: unknown) => {
        ctx.ui.notify(
          `Frontier preview could not load the OMP host modules. This extension targets OMP 19.5.1. ${errorMessage(error)}`,
          "error",
        );
        return undefined;
      });
      if (!host) return;

      const {
        frontierChart,
        buildSessionModelScope,
        createModelBrowserSource,
        resolveRoleChain,
        formatModelStringWithRouting,
        cfgRetryUsageAwareFallback,
        serviceTierForModel,
        sendsImageInputOnWire,
      } = host;
      const settings = pi.pi.settings;
      // Use the picker's wire-tier resolver with this session's live tiers, not the configured defaults.
      const tiers = pi.getServiceTiers();
      const source = createModelBrowserSource(settings, model => serviceTierForModel(settings, model, tiers));
      const usageAwareFallback = cfgRetryUsageAwareFallback.get(settings);
      const lines = [
        "Frontier roles preview (OMP model picker: All)",
        "Metrics describe folded chart points, not individual routes. Prices are blended list USD per million tokens, not actual route or subscription charges.",
        `OMP usage-aware fallback (${cfgRetryUsageAwareFallback.id}): ${usageAwareFallback ? "enabled" : "disabled"}.`,
        "Native effective models use generic OMP role resolution. @vision proposals require routes that can send images.",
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

        const roleInfo = source.getRoleInfo(role);
        const selectors = new Set<string>();
        const pool: (typeof scope.availableItems)[number]["model"][] = [];
        for (const row of scope.availableItems) {
          if (!roleInfo.accepts(row.model)) continue;
          pool.push(row.model);
          if (chart?.points.length && (role !== "vision" || sendsImageInputOnWire(row.model))) {
            selectors.add(row.selector);
          }
        }

        const native = resolveRoleChain(role, settings, pool)[0];
        lines.push(`  Native effective model: ${native ? formatModelStringWithRouting(native.model) : "(unresolved)"}`);
        if (!chart) {
          lines.push("  Proposed route: (none) — model frontier chart unavailable.");
          continue;
        }

        // The wire type permits anonymous points, but the host chart always sets an ID and label.
        const points = chart.points as readonly FrontierPoint[];
        const candidates = eligibleFrontier(points, chart.routes, selector => selectors.has(selector));
        const proposal = chooseFrontierRoute(role, candidates, policy);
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

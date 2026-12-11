import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { eligibleFrontier, type FrontierPoint, ROLES } from "./frontier.ts";

const metrics = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 8, useGrouping: false });
const speed = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1, useGrouping: false });

/** Load the version-sensitive OMP internals only when the preview runs. */
async function loadHostModules() {
  const [chart, browser, source, resolver] = await Promise.all([
    import("@oh-my-pi/pi-coding-agent/modes/view-model/overlays/model-frontier"),
    import("@oh-my-pi/pi-coding-agent/modes/view-model/overlays/model-browser"),
    import("@oh-my-pi/pi-coding-agent/modes/model-browser-source"),
    import("@oh-my-pi/pi-coding-agent/config/model-resolver"),
  ]);
  const { frontierChart } = chart;
  const { buildSessionModelScope } = browser;
  const { createModelBrowserSource } = source;
  const { resolveRoleChain, formatModelStringWithRouting } = resolver;
  if (
    typeof frontierChart !== "function" ||
    typeof buildSessionModelScope !== "function" ||
    typeof createModelBrowserSource !== "function" ||
    typeof resolveRoleChain !== "function" ||
    typeof formatModelStringWithRouting !== "function"
  ) {
    throw new Error("A required model picker or resolver export is missing.");
  }
  return {
    frontierChart,
    buildSessionModelScope,
    createModelBrowserSource,
    resolveRoleChain,
    formatModelStringWithRouting,
  };
}

/** Register a read-only comparison of current role assignments and the All chart. */
export default function frontierRoles(pi: ExtensionAPI): void {
  pi.registerCommand("frontier-roles", {
    description: "Preview OMP's price and intelligence frontier by role",
    async handler(args, ctx) {
      if (args.trim() !== "preview") {
        ctx.ui.notify("Usage: /frontier-roles preview", "info");
        return;
      }

      const host = await loadHostModules().catch((error: unknown) => {
        const reason = error instanceof Error ? error.message : String(error);
        ctx.ui.notify(
          `Frontier preview could not load the OMP model picker and resolver. This extension targets OMP 19.5.1. ${reason}`,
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
      } = host;
      const settings = pi.pi.settings;
      const source = createModelBrowserSource(settings);
      const scope = buildSessionModelScope(source, ctx.modelRegistry, []);
      const chart = frontierChart(scope.availableItems, source, scope.roles);
      // The generic wire type permits anonymous points, but `frontierChart` sets an ID and label on every point.
      const points = chart.points as readonly FrontierPoint[];
      const lines = [
        "Frontier roles preview (OMP model picker: All)",
        "Price is blended list USD/M tokens. Metrics describe folded chart points, not individual routes.",
        "Subscription billing and quota are not checked.",
      ];
      if (scope.error) lines.push(`Model registry: ${scope.error}`);

      for (const role of ROLES) {
        const roleInfo = source.getRoleInfo(role);
        const selectors = new Set<string>();
        const pool: (typeof scope.availableItems)[number]["model"][] = [];
        for (const row of scope.availableItems) {
          if (!roleInfo.accepts(row.model)) continue;
          selectors.add(row.selector);
          pool.push(row.model);
        }

        const explicit = settings.getModelRole(role);
        const native = resolveRoleChain(role, settings, pool)[0];
        const candidates = eligibleFrontier(points, chart.routes, selector => selectors.has(selector));
        lines.push(
          "",
          `@${role}`,
          `  Explicit setting: ${explicit === undefined ? "(unset)" : explicit}`,
          `  Native effective model: ${native ? formatModelStringWithRouting(native.model) : "(unresolved)"}`,
        );
        if (!candidates.length) {
          lines.push("  No eligible frontier candidates.");
          continue;
        }
        lines.push("  Eligible frontier candidates:");
        for (const { point, routes } of candidates) {
          const throughput = point.size == null ? "" : ` · ${speed.format(point.size)} t/s`;
          lines.push(
            `  - ${point.label}: $${metrics.format(point.x)}/M · Int ${metrics.format(point.y)}${throughput}`,
            `    Eligible routes: ${routes.join(", ")}`,
          );
        }
      }
      ctx.ui.notify(lines.join("\n"), "info");
    },
  });
}

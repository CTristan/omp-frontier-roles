import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { formatModelStringWithRouting, resolveRoleChain } from "@oh-my-pi/pi-coding-agent/config/model-resolver";
import { cfgRetryFallbackChains, cfgRetryUsageAwareFallback } from "@oh-my-pi/pi-coding-agent/session/settings";

const roles = ["smol", "default", "slow", "plan", "advisor", "commit"] as const;

export interface SessionSnapshot {
  active: string | null;
  id: string;
  roles: Record<(typeof roles)[number], {
    value: string | null;
    source: string;
    global: string | null;
    chain: string[];
  }>;
  fallbackChains: Record<string, string[]>;
  usageAwareFallback: boolean;
}

/** Observe the running OMP session; exercise the native setter only on request. */
export default function registerSessionProbe(pi: ExtensionAPI): void {
  pi.registerCommand("frontier-roles-test-snapshot", {
    description: "Read the isolated test session's effective model roles",
    /** Optionally replace and clear startup picks as the model hub would. */
    async handler(edit, ctx) {
      const settings = pi.pi.settings;
      if (edit) {
        settings.setModelRole("smol", edit);
        settings.setModelRole("slow", undefined);
        await settings.flush();
      }
      const models = ctx.modelRegistry.getAvailable();
      const snapshot: SessionSnapshot = {
        active: ctx.model ? formatModelStringWithRouting(ctx.model) : null,
        id: ctx.sessionManager.getSessionId(),
        roles: Object.fromEntries(roles.map(role => [role, {
          value: settings.getModelRole(role) ?? null,
          source: settings.getModelRoleProvenance(role),
          global: settings.getGlobalModelRole(role) ?? null,
          chain: resolveRoleChain(role, settings, models).map(({ model }) => formatModelStringWithRouting(model)),
        }])) as SessionSnapshot["roles"],
        fallbackChains: cfgRetryFallbackChains.get(settings),
        usageAwareFallback: cfgRetryUsageAwareFallback.get(settings),
      };
      ctx.ui.notify(`frontier-roles-test-snapshot ${JSON.stringify(snapshot)}`, "info");
    },
  });
}

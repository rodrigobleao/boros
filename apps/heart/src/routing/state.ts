import {
  type AddableAi,
  type AiEntry,
  type AiHealth,
  type AuthKind,
  type CatalogueAi,
  type RoutingMatrix,
  type RoutingPreview,
  type RoutingState,
  RUNTIMES,
  type RuntimeId,
  type RuntimeTool,
  type Settings,
  TIERS,
  type UsageSnapshot,
} from "@boros/shared";
import type { AvailabilityCause, RuntimeStatus } from "../runtimes/types";
import { type ResolveOptions, resolveMatrix } from "./resolve";

/** What the heart knows of this Mac and of its AIs right now, besides the settings. */
export interface RoutingFacts {
  /** Each runtime's status on this Mac; a runtime missing here counts as not installed. */
  status: Partial<Record<RuntimeId, RuntimeStatus>>;
  /** Runtimes that passed the isolation test (ADR 0003). */
  isolated: (runtime: RuntimeId) => boolean;
  /** Until when an AI rests after an availability failure; null when it does not. */
  restingUntil: (id: string) => Date | null;
  /** Why an AI rests; null when it does not or the cause is unknown. */
  restCause: (id: string) => AvailabilityCause | null;
  usage: UsageSnapshot[];
}

/** How each runtime is paid for: the API-key runtimes come with their own card (UI-30). */
const AUTH_OF: Record<RuntimeId, AuthKind> = {
  claude: "subscription",
  codex: "subscription",
  fake: "local",
  acp: "subscription",
};

/** The resolver's view of the facts, as the sessions use it. */
export function resolveOptions(facts: RoutingFacts): Omit<ResolveOptions, "avoidFamily"> {
  return {
    isolated: facts.isolated,
    installed: (runtime) => facts.status[runtime]?.installed === true,
    cooling: (e) => facts.restingUntil(e.id) !== null,
    restingUntil: (e) => facts.restingUntil(e.id),
  };
}

/** The models a runtime offers: its tiers' own first, then its extra ones, once each. */
export function offeredModels(settings: Settings, runtime: RuntimeId): string[] {
  const config = settings.runtimes[runtime];
  return [...new Set([...TIERS.map((t) => config.tiers[t]), ...(config.models ?? [])])];
}

function health(settings: Settings, e: AiEntry, facts: RoutingFacts): AiHealth {
  const until = facts.restingUntil(e.id);
  const state: AiHealth["state"] = !settings.runtimes[e.runtime].enabled
    ? "disabled"
    : facts.status[e.runtime]?.installed !== true
      ? "not_installed"
      : until
        ? "resting"
        : !facts.isolated(e.runtime) && e.capabilities.sandbox
          ? "not_isolated"
          : "ok";
  return { state, restingUntil: until?.toISOString() ?? null };
}

function tools(settings: Settings, facts: RoutingFacts): RuntimeTool[] {
  return RUNTIMES.map((runtime) => {
    const status = facts.status[runtime];
    const installed = status?.installed === true;
    const authFailed = settings.ais.some((e) => e.runtime === runtime && facts.restCause(e.id) === "auth");
    return {
      runtime,
      enabled: settings.runtimes[runtime].enabled,
      installed,
      version: status?.version ?? null,
      detail: status?.detail ?? "not checked",
      login: !installed ? "unknown" : authFailed ? "failed" : "ok",
      isolated: facts.isolated(runtime),
      authKind: AUTH_OF[runtime],
      models: offeredModels(settings, runtime),
    };
  });
}

/** What `Add AI` offers: installed runtimes paid by subscription or run locally, each model they offer. */
export function addable(settings: Settings, facts: RoutingFacts): AddableAi[] {
  return RUNTIMES.filter((r) => facts.status[r]?.installed === true && AUTH_OF[r] !== "apiKey").flatMap(
    (runtime) =>
      offeredModels(settings, runtime).map((model) => ({ runtime, model, authKind: AUTH_OF[runtime] })),
  );
}

/** GET /api/routing: the matrix, the catalogue with health and quota, the runtimes, what may be added, every cell. */
export function routingState(settings: Settings, facts: RoutingFacts): RoutingState {
  const quota = new Map(facts.usage.map((u) => [u.runtime, { session: u.session, weekly: u.weekly }]));
  const catalogue: CatalogueAi[] = settings.ais.map((ai) => ({
    ai,
    health: health(settings, ai, facts),
    quota: quota.get(ai.runtime) ?? null,
  }));
  return {
    matrix: settings.routing.matrix,
    catalogue,
    runtimes: tools(settings, facts),
    addable: addable(settings, facts),
    cells: resolveMatrix(settings, resolveOptions(facts)),
  };
}

/** A draft matrix (and catalogue) resolved without saving it, and the cells it leaves with no usable AI. */
export function previewRouting(
  settings: Settings,
  draft: { matrix: RoutingMatrix; ais?: AiEntry[] },
  facts: RoutingFacts,
): RoutingPreview {
  const next: Settings = {
    ...settings,
    ais: draft.ais ?? settings.ais,
    routing: { ...settings.routing, matrix: draft.matrix },
  };
  const cells = resolveMatrix(next, resolveOptions(facts));
  return {
    cells,
    unusable: cells.filter((c) => c.pick === null).map((c) => ({ role: c.role, risk: c.risk })),
  };
}

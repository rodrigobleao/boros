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
import { explainHealth, explainQuota, explainSetup } from "./plain";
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

function runtimeLogin(settings: Settings, facts: RoutingFacts, runtime: RuntimeId): RuntimeTool["login"] {
  const status = facts.status[runtime];
  if (!status?.installed || status.login === "unknown") return "unknown";
  if (status.login) return status.login === "signed_out" ? "failed" : "ok";
  // Older adapters only signal failed logins through an AI's rest cause.
  return settings.ais.some((e) => e.runtime === runtime && facts.restCause(e.id) === "auth")
    ? "failed"
    : "ok";
}

function tools(
  settings: Settings,
  facts: RoutingFacts,
  quotas: Map<RuntimeId, CatalogueAi["quota"]>,
): RuntimeTool[] {
  return RUNTIMES.map((runtime) => {
    const status = facts.status[runtime];
    const installed = status?.installed === true;
    const login = runtimeLogin(settings, facts, runtime);
    const setupFacts = {
      installed,
      login,
      enabled: settings.runtimes[runtime].enabled,
      isolated: facts.isolated(runtime),
    };
    const quota = quotas.get(runtime) ?? null;
    return {
      runtime,
      ...setupFacts,
      ...explainSetup(setupFacts),
      quota,
      quotaPlain: explainQuota(quota),
      version: status?.version ?? null,
      detail: status?.detail ?? "not checked",
      authKind: AUTH_OF[runtime],
      models: status?.models ? [...new Set(status.models.ids)] : offeredModels(settings, runtime),
      modelsSource: status?.models ? "reported" : "configured",
    };
  });
}

/** What `Add AI` offers: installed runtimes paid by subscription or run locally, each model they offer. */
export function addable(
  settings: Settings,
  facts: RoutingFacts,
  runtimes = tools(settings, facts, new Map()),
): AddableAi[] {
  return runtimes
    .filter((t) => t.installed && t.authKind !== "apiKey")
    .flatMap(({ runtime, models, modelsSource, authKind }) =>
      models
        .filter(
          (model) =>
            modelsSource !== "reported" ||
            !settings.ais.some((ai) => ai.runtime === runtime && ai.model === model),
        )
        .map((model) => ({ runtime, model, authKind })),
    );
}

/** GET /api/routing: the matrix, the catalogue with health and quota, the runtimes, what may be added, every cell. */
export function routingState(settings: Settings, facts: RoutingFacts): RoutingState {
  const quota = new Map(
    facts.usage.map(({ runtime, session, weekly }) => [
      runtime,
      session.usedPct === null && weekly.usedPct === null ? null : { session, weekly },
    ]),
  );
  const catalogue: CatalogueAi[] = settings.ais.map((ai) => {
    const current = health(settings, ai, facts);
    return {
      ai,
      health: current,
      ...explainHealth(current, current.state === "resting" ? facts.restCause(ai.id) : null),
      quota: quota.get(ai.runtime) ?? null,
    };
  });
  const runtimes = tools(settings, facts, quota);
  return {
    matrix: settings.routing.matrix,
    catalogue,
    runtimes,
    addable: addable(settings, facts, runtimes),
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

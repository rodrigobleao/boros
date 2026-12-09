import {
  type AddableRuntime,
  type AiBlockedRole,
  type AiChain,
  type AiEntry,
  type AiHealth,
  type AiListEntry,
  type AiListView,
  type AiPreview,
  type AiQuotaWindow,
  type AiUncovered,
  EXECUTOR_ROLES,
  missingCapabilities,
  RISK_LEVELS,
  type Risk,
  ROLES,
  RUNTIMES,
  type RuntimeId,
  type Settings,
  TIERS,
  type UsageSnapshot,
} from "@boros/shared";
import { eligibleEntries } from "../settings/roles";

export interface AiListDeps {
  settings: Settings;
  /** When the AI rests until; null when it is not resting. */
  restingUntil: (id: string) => Date | null;
  usage: (runtime: RuntimeId) => UsageSnapshot;
  /** Runtimes whose tool is installed on this Mac. */
  installed: ReadonlySet<RuntimeId>;
  /** Runtimes that passed the isolation test. */
  isolated: (runtime: RuntimeId) => boolean;
}

const window = (w: UsageSnapshot["session"]): AiQuotaWindow => ({ usedPct: w.usedPct, resetsAt: w.resetsAt });

function health(e: AiEntry, d: AiListDeps, snapshot: UsageSnapshot): AiHealth {
  if (!d.installed.has(e.runtime)) return { state: "notInstalled" };
  const until = d.restingUntil(e.id);
  if (!until) return { state: "ok" };
  // A resting AI whose plan is used up is rate-limited; one that rests for another availability failure is not.
  const usedUp = [snapshot.session, snapshot.weekly].some((w) => (w.usedPct ?? 0) >= 100);
  return usedUp ? { state: "rateLimited", until: until.toISOString() } : { state: "unreachable" };
}

/** The models an installed subscription or local runtime offers: its tiers' own, then its extra ones, once each. */
export function addableRuntimes(settings: Settings, installed: ReadonlySet<RuntimeId>): AddableRuntime[] {
  return RUNTIMES.filter((r) => installed.has(r)).map((runtime) => {
    const config = settings.runtimes[runtime];
    return {
      runtime,
      authKind: runtime === "fake" ? "local" : "subscription",
      models: [...new Set([...TIERS.map((t) => config.tiers[t]), ...(config.models ?? [])])],
    };
  });
}

export function aiListView(d: AiListDeps): AiListView {
  const entries: AiListEntry[] = d.settings.ais.map((e) => {
    const snapshot = d.usage(e.runtime);
    return {
      id: e.id,
      runtime: e.runtime,
      model: e.model,
      family: e.family,
      authKind: e.authKind,
      roles: e.roles,
      riskCeiling: e.riskCeiling,
      capabilities: e.capabilities,
      health: health(e, d, snapshot),
      quota: { session: window(snapshot.session), weekly: window(snapshot.weekly) },
    };
  });
  return { entries, addable: addableRuntimes(d.settings, d.installed) };
}

const CAPABILITY_WORDS = {
  toolUse: "tool use",
  reasoning: "reasoning",
  sandbox: "the sandbox",
  web: "web access",
  resume: "resuming sessions",
} as const;

/**
 * What the proposed list does, with the HEART-17 resolver: who takes each role at each risk (the first eligible
 * entry, then its fallbacks), the roles an entry cannot take and why, and the roles nobody can take.
 */
export function previewAiList(
  settings: Settings,
  ais: AiEntry[],
  isolated: (r: RuntimeId) => boolean,
): AiPreview {
  const proposed: Settings = { ...settings, ais };
  const chains: AiChain[] = [];
  const uncovered: AiUncovered[] = [];
  for (const role of ROLES) {
    const empty: Risk[] = [];
    for (const risk of RISK_LEVELS) {
      const chain = eligibleEntries(proposed, role, risk, isolated).map((e) => e.id);
      chains.push({ role, risk, chain });
      if (chain.length === 0) empty.push(risk);
    }
    if (empty.length > 0) uncovered.push({ role, risks: empty });
  }
  const blocked: AiBlockedRole[] = [];
  for (const e of ais) {
    for (const role of ROLES) {
      const missing = missingCapabilities(e, role);
      if (missing.length > 0) {
        const words = missing.map((c) => CAPABILITY_WORDS[c as keyof typeof CAPABILITY_WORDS] ?? c);
        blocked.push({ id: e.id, role, reason: "capability", detail: `needs ${words.join(" and ")}` });
      } else if (EXECUTOR_ROLES.includes(role) && !isolated(e.runtime)) {
        blocked.push({
          id: e.id,
          role,
          reason: "isolation",
          detail: "its runtime has not passed the isolation test",
        });
      }
    }
  }
  return { chains, blocked, uncovered };
}

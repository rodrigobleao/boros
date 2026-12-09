import {
  type AiEntry,
  type Effort,
  type Role,
  type RuntimeId,
  type Settings,
  supportsEffort,
  TIERS,
} from "@boros/shared";

/** What each role does, as the Settings page names it. */
export const ACTION_LABELS: Record<Role, string> = {
  head: "Project chat",
  interview: "Interview",
  planning: "Planning",
  fang: "Implement",
  chew: "Review",
  handoff: "Handoff",
  mechanical: "Mechanical tasks",
  judge: "Judge",
};

/** The capabilities an entry switches on or off, as the Settings page names them (the context window is a number). */
export const CAPABILITY_LABELS = {
  toolUse: "tool use",
  reasoning: "reasoning",
  sandbox: "sandbox",
  web: "web",
  resume: "resume",
} as const satisfies Partial<Record<keyof AiEntry["capabilities"], string>>;

/** The models an entry on this runtime may pick: the tiers' own first, then the runtime's extra ones, once each. */
export function modelChoices(runtimes: Settings["runtimes"], runtime: RuntimeId): string[] {
  const config = runtimes[runtime];
  return [...new Set([...TIERS.map((t) => config.tiers[t]), ...(config.models ?? [])])];
}

/** Shown next to the effort of a runtime that takes none; null when the runtime uses it. */
export function effortNote(runtime: RuntimeId): string | null {
  return supportsEffort(runtime) ? null : `${runtime} takes no effort level: it is ignored`;
}

/** Choose a model for an entry. A tier it stood for no longer applies: the model is shown as chosen. */
export function withModel(e: AiEntry, model: string): AiEntry {
  const { tier: _tier, ...rest } = e;
  return model.trim() === "" ? e : { ...rest, model };
}

/** Choose an effort for an entry; an empty choice goes back to the runtime's default. */
export function withEffort(e: AiEntry, effort: Effort | ""): AiEntry {
  const { effort: _effort, ...rest } = e;
  return effort === "" ? rest : { ...rest, effort };
}

/**
 * Move an entry to another runtime: its model stays when the new runtime offers it, otherwise it becomes that
 * runtime's standard model.
 */
export function withRuntime(e: AiEntry, runtimes: Settings["runtimes"], runtime: RuntimeId): AiEntry {
  const { tier: _tier, ...rest } = e;
  const model = modelChoices(runtimes, runtime).includes(e.model)
    ? e.model
    : runtimes[runtime].tiers.standard;
  return { ...rest, runtime, model };
}

/** Give an entry a role, or take it away. */
export function toggleRole(e: AiEntry, role: Role): AiEntry {
  return { ...e, roles: e.roles.includes(role) ? e.roles.filter((r) => r !== role) : [...e.roles, role] };
}

/** Move the entry at `index` up (-1) or down (+1) the list; the order is the routing priority. */
export function moveEntry(list: AiEntry[], index: number, delta: -1 | 1): AiEntry[] {
  const to = index + delta;
  const entry = list[index];
  const other = list[to];
  if (entry === undefined || other === undefined) return list;
  const out = [...list];
  out[to] = entry;
  out[index] = other;
  return out;
}

/** A new entry at the end of the list: the runtime's standard model, with no role yet, under an unused id. */
export function newEntry(list: AiEntry[], runtimes: Settings["runtimes"], runtime: RuntimeId): AiEntry {
  const model = runtimes[runtime].tiers.standard;
  const base = `${runtime}-${model}`.toLowerCase().replace(/[^a-z0-9._-]+/g, "-");
  const taken = new Set(list.map((e) => e.id));
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  return {
    id,
    runtime,
    model,
    family: runtime === "claude" ? "anthropic" : runtime === "codex" ? "openai" : runtime,
    authKind: runtime === "fake" ? "local" : "subscription",
    capabilities: {
      toolUse: true,
      contextWindow: 200_000,
      reasoning: true,
      sandbox: true,
      web: true,
      resume: true,
    },
    roles: [],
    riskCeiling: "high",
  };
}

/** One line for an entry: the model it runs and its effort. */
export function describeEntry(e: AiEntry): string {
  return e.effort && supportsEffort(e.runtime) ? `${e.model}/${e.effort}` : e.model;
}

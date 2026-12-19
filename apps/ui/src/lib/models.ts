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
  rescue: "Rescue review round",
  scope: "Scope narrowing",
  operator: "Incident operator",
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

/** One line for an entry: the model it runs and its effort. */
export function describeEntry(e: AiEntry): string {
  return e.effort && supportsEffort(e.runtime) ? `${e.model}/${e.effort}` : e.model;
}

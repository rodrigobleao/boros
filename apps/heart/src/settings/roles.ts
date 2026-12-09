import {
  type AiEntry,
  type Effort,
  EXECUTOR_ROLES,
  missingCapabilities,
  type Risk,
  type Role,
  type RuntimeId,
  type Settings,
  supportsEffort,
  TIERS,
  type Tier,
  withinCeiling,
} from "@boros/shared";

export interface ResolvedRole {
  /** The id of the AI list's entry that plays the role. */
  ai: string;
  family: string;
  runtime: RuntimeId;
  /** The runtime's tier whose model this is ("standard" for a model no tier names). */
  tier: Tier;
  model: string;
  /** Null when the entry sets none or its runtime takes no effort level. */
  effort: Effort | null;
  /** Set when a review could not go to another family than the author's (`avoidFamily`). */
  sameFamily: boolean;
}

export interface ResolveOptions {
  /** Runtimes that failed the isolation test cannot execute (fang, handoff). */
  isolated?: (runtime: RuntimeId) => boolean;
  /** Entries resting after an availability failure. */
  cooling?: (entry: AiEntry) => boolean;
  /** Prefer an entry of another family (a review of this family's work). */
  avoidFamily?: string | null;
}

/**
 * The entries that may play a role for a card of this risk, in list order: they list the role, are trusted with the
 * risk, have what the role needs and run on an enabled runtime, isolated for executor roles.
 */
export function eligibleEntries(
  settings: Settings,
  role: Role,
  risk: Risk | null,
  isolated: (runtime: RuntimeId) => boolean = () => true,
): AiEntry[] {
  const executor = EXECUTOR_ROLES.includes(role);
  return settings.ais.filter(
    (e) =>
      e.roles.includes(role) &&
      withinCeiling(e.riskCeiling, risk) &&
      missingCapabilities(e, role).length === 0 &&
      settings.runtimes[e.runtime].enabled &&
      (!executor || isolated(e.runtime)),
  );
}

/**
 * Pick who plays a role (ADR 0031): the first eligible entry not resting after an availability failure; when every
 * eligible entry rests, the first eligible one (the work waits on it rather than stopping). A review prefers another
 * family than the author's and says when it cannot.
 */
export function resolveRole(
  settings: Settings,
  role: Role,
  risk: Risk | null,
  options: ResolveOptions | ((runtime: RuntimeId) => boolean) = {},
): ResolvedRole {
  const opts: ResolveOptions = typeof options === "function" ? { isolated: options } : options;
  const eligible = eligibleEntries(settings, role, risk, opts.isolated);
  const awake = eligible.filter((e) => !opts.cooling?.(e));
  const pool = awake.length > 0 ? awake : eligible;
  const avoid = opts.avoidFamily ?? null;
  const entry = (avoid !== null ? pool.find((e) => e.family !== avoid) : undefined) ?? pool[0];
  if (!entry) throw new Error(`no usable AI for role "${role}"${risk ? ` at ${risk} risk` : ""}`);
  return {
    ai: entry.id,
    family: entry.family,
    runtime: entry.runtime,
    tier: tierOf(settings, entry),
    model: entry.model,
    effort: entry.effort && supportsEffort(entry.runtime) ? entry.effort : null,
    sameFamily: avoid !== null && entry.family === avoid,
  };
}

function tierOf(settings: Settings, entry: AiEntry): Tier {
  if (entry.tier) return entry.tier;
  const tiers = settings.runtimes[entry.runtime].tiers;
  return TIERS.find((t) => tiers[t] === entry.model) ?? "standard";
}

import {
  type AiEntry,
  type CellResolution,
  type ChainLink,
  chainFor,
  type Effort,
  EXECUTOR_ROLES,
  type LinkRule,
  missingCapabilities,
  type ReviewRule,
  RISK_LEVELS,
  type Risk,
  ROLES,
  type Role,
  type RuntimeId,
  type Settings,
  supportsEffort,
  TIERS,
  type Tier,
} from "@boros/shared";

export interface ResolvedRole {
  /** The id of the catalogue's AI that plays the role. */
  ai: string;
  family: string;
  runtime: RuntimeId;
  /** The runtime's tier whose model this is ("standard" for a model no tier names). */
  tier: Tier;
  model: string;
  /** Null when the AI sets none or its runtime takes no effort level. */
  effort: Effort | null;
  /** Set when a review could not go to another family than the author's (`avoidFamily`). */
  sameFamily: boolean;
}

/** What the resolver knows besides the settings. Every predicate defaults to "yes, usable". */
export interface ResolveOptions {
  /** Runtimes that failed the isolation test cannot execute (fang, handoff). */
  isolated?: (runtime: RuntimeId) => boolean;
  /** Runtimes present on this Mac. */
  installed?: (runtime: RuntimeId) => boolean;
  /** AIs resting after an availability failure. */
  cooling?: (entry: AiEntry) => boolean;
  /** Until when a resting AI rests, for the reason shown in the cell. */
  restingUntil?: (entry: AiEntry) => Date | null;
  /** The author's family (a review of this family's work): avoided only when the row alternates families. */
  avoidFamily?: string | null;
  /** The AI whose work a review reviews: what the review rules (`routing.reviewRules`) match on. */
  author?: ReviewAuthor | null;
}

/** The implementer of the work a review reviews, as the review rules match it. */
export interface ReviewAuthor {
  runtime: RuntimeId;
  model: string;
  family: string;
}

/** Every rule that keeps a link from playing the role, except the family rule, which depends on the other links. */
function linkRules(settings: Settings, role: Role, e: AiEntry, o: ResolveOptions): LinkRule[] {
  const rules: LinkRule[] = [];
  if (!settings.runtimes[e.runtime].enabled)
    rules.push({ rule: "disabled", detail: `the ${e.runtime} runtime is off` });
  const missing = missingCapabilities(e, role);
  if (missing.length > 0) rules.push({ rule: "capability", detail: `lacks ${missing.join(" and ")}` });
  if (EXECUTOR_ROLES.includes(role) && !(o.isolated ?? (() => true))(e.runtime))
    rules.push({ rule: "isolation", detail: `${e.runtime} has not passed the isolation test` });
  if (!(o.installed ?? (() => true))(e.runtime))
    rules.push({ rule: "not_installed", detail: `${e.runtime} is not installed on this Mac` });
  if (o.cooling?.(e)) {
    const until = o.restingUntil?.(e) ?? null;
    rules.push({
      rule: "resting",
      detail: until ? `rests until ${until.toISOString()}` : "rests after an availability failure",
    });
  }
  return rules;
}

/**
 * Resolve one cell of the routing matrix (ADR 0056): the role's chain for this risk (the cell's, or the row default
 * when the cell is empty or there is no risk), then the first link that is in the catalogue, on an enabled runtime,
 * has what the role needs, is isolated (executor roles), installed and not resting. When every such link rests, the
 * first one (the work waits on it). A row that alternates families prefers a link of another family than the
 * author's. Every link the pick passed over says why.
 */
export function resolveCell(
  settings: Settings,
  role: Role,
  risk: Risk | null,
  options: ResolveOptions = {},
): CellResolution {
  const cell = chainCell(settings, role, risk, options);
  const matched = reviewRuleFor(settings, role, risk, options.author ?? null);
  return matched ? withRule(settings, cell, matched, options) : cell;
}

/** The cell as its chain alone resolves it. */
function chainCell(
  settings: Settings,
  role: Role,
  risk: Risk | null,
  options: ResolveOptions,
): CellResolution {
  const row = settings.routing.matrix[role];
  const { chain, source } = chainFor(row, risk);
  const byId = new Map(settings.ais.map((e) => [e.id, e]));
  const links = chain.map((id) => {
    const entry = byId.get(id) ?? null;
    const rules: LinkRule[] = entry
      ? linkRules(settings, role, entry, options)
      : [{ rule: "unknown", detail: `no AI "${id}" in the catalogue` }];
    return { id, entry, rules };
  });
  const eligible = links.filter((l) => l.entry && l.rules.every((r) => r.rule === "resting"));
  const awake = eligible.filter((l) => l.rules.length === 0);
  const pool = awake.length > 0 ? awake : eligible;
  const avoid = row.alternateFamily ? (options.avoidFamily ?? null) : null;
  const pick = (avoid !== null ? pool.find((l) => l.entry?.family !== avoid) : undefined) ?? pool[0];
  const pickAt = pick ? links.indexOf(pick) : links.length;
  const sameFamily = avoid !== null && pick?.entry?.family === avoid;
  const out: ChainLink[] = links.map((l, i) => {
    const rules = [...l.rules];
    // A usable link before the pick was passed over for its family only.
    if (i < pickAt && pool.includes(l) && avoid !== null)
      rules.push({ rule: "family", detail: `a review of ${avoid} work goes to another family first` });
    return {
      ai: l.id,
      runtime: l.entry?.runtime ?? null,
      model: l.entry?.model ?? null,
      family: l.entry?.family ?? null,
      effort: l.entry ? effortOf(l.entry) : null,
      state: i < pickAt ? "skipped" : i === pickAt ? "picked" : "fallback",
      rules,
    };
  });
  return {
    role,
    risk,
    source,
    alternateFamily: row.alternateFamily,
    avoidFamily: avoid,
    chain: out,
    pick: pick?.id ?? null,
    waits: pick !== undefined && pick.rules.length > 0,
    sameFamily,
  };
}

/** A review rule by name, as the settings hold it. */
export interface NamedReviewRule {
  name: string;
  rule: ReviewRule;
}

/**
 * The first review rule (#1280) that matches a review of this author's work at this risk; null for any other role,
 * for work without a risk or author, or when no rule matches. Rules set to null are removed ones.
 */
export function reviewRuleFor(
  settings: Settings,
  role: Role,
  risk: Risk | null,
  author: ReviewAuthor | null,
): NamedReviewRule | null {
  if (role !== "chew" || risk === null || author === null) return null;
  for (const [name, rule] of Object.entries(settings.routing.reviewRules)) {
    if (!rule?.risks.includes(risk)) continue;
    const m = rule.implementer;
    if (m.runtime !== undefined && m.runtime !== author.runtime) continue;
    if (m.model !== undefined && m.model !== author.model) continue;
    if (m.family !== undefined && m.family !== author.family) continue;
    return { name, rule };
  }
  return null;
}

/** The preferred reviewer of a rule in words: `<model> (<effort>) on <runtime>`. */
export function preferredText(rule: ReviewRule): string {
  const p = rule.prefer;
  return `${p.model}${p.effort ? ` (${p.effort})` : ""} on ${p.runtime}`;
}

/**
 * A cell whose review rule matched: the catalogue's AI it prefers takes the work when it can (the other links follow
 * as fallbacks); otherwise the chain's own pick stands and the cell says why the rule's AI could not.
 */
function withRule(
  settings: Settings,
  cell: CellResolution,
  matched: NamedReviewRule,
  options: ResolveOptions,
): CellResolution {
  const { name, rule } = matched;
  const prefers = preferredText(rule);
  const fallback = (why: string): CellResolution => ({
    ...cell,
    rule: { name, prefers, applied: false, fallback: why },
  });
  const p = rule.prefer;
  const entry = settings.ais.find(
    (e) =>
      e.runtime === p.runtime && e.model === p.model && (p.effort === undefined || e.effort === p.effort),
  );
  if (!entry) return fallback(`no AI of the catalogue plays ${prefers}`);
  const rules = linkRules(settings, cell.role, entry, options);
  if (rules.length > 0)
    return fallback(`\`${entry.id}\` cannot take it (${rules.map((r) => r.detail).join("; ")})`);
  const avoid = cell.avoidFamily;
  if (rule.otherFamily && avoid !== null && entry.family === avoid)
    return fallback(`\`${entry.id}\` is of the author's family (${avoid})`);
  const picked: ChainLink = {
    ai: entry.id,
    runtime: entry.runtime,
    model: entry.model,
    family: entry.family,
    effort: effortOf(entry),
    state: "picked",
    rules: [],
  };
  const rest = cell.chain
    .filter((l) => l.ai !== entry.id)
    .map((l): ChainLink => ({ ...l, state: "fallback", rules: l.rules.filter((r) => r.rule !== "family") }));
  return {
    ...cell,
    chain: [picked, ...rest],
    pick: entry.id,
    waits: false,
    // The rule chose this reviewer on purpose: not a fallback to the author's family for want of another one.
    sameFamily: false,
    rule: { name, prefers, applied: true, fallback: null },
  };
}

function effortOf(e: AiEntry): Effort | null {
  return e.effort && supportsEffort(e.runtime) ? e.effort : null;
}

/** Who plays a role for a card of this risk; throws when no link of its chain is usable. */
export function resolveRole(
  settings: Settings,
  role: Role,
  risk: Risk | null,
  options: ResolveOptions | ((runtime: RuntimeId) => boolean) = {},
): ResolvedRole {
  const opts: ResolveOptions = typeof options === "function" ? { isolated: options } : options;
  const cell = resolveCell(settings, role, risk, opts);
  return toResolved(settings, cell);
}

/** The pick of a resolved cell, as a session starts on it; throws when the cell has none. */
export function toResolved(settings: Settings, cell: CellResolution): ResolvedRole {
  const entry = settings.ais.find((e) => e.id === cell.pick);
  if (!entry)
    throw new Error(`no usable AI for role "${cell.role}"${cell.risk ? ` at ${cell.risk} risk` : ""}`);
  return {
    ai: entry.id,
    family: entry.family,
    runtime: entry.runtime,
    tier: tierOf(settings, entry),
    model: entry.model,
    effort: effortOf(entry),
    sameFamily: cell.sameFamily,
  };
}

function tierOf(settings: Settings, entry: AiEntry): Tier {
  if (entry.tier) return entry.tier;
  const tiers = settings.runtimes[entry.runtime].tiers;
  return TIERS.find((t) => tiers[t] === entry.model) ?? "standard";
}

/**
 * Every role at one risk (null: the row defaults), as a card of that risk would be routed. A row that alternates
 * families reviews the work of the fang row's pick at the same risk.
 */
export function resolveRisk(
  settings: Settings,
  risk: Risk | null,
  options: Omit<ResolveOptions, "avoidFamily"> = {},
): CellResolution[] {
  const author = resolveCell(settings, "fang", risk, options);
  const authorFamily = settings.ais.find((e) => e.id === author.pick)?.family ?? null;
  return ROLES.map((role) =>
    resolveCell(settings, role, risk, { ...options, avoidFamily: role === "fang" ? null : authorFamily }),
  );
}

/** Every cell of the matrix: each role's row default, then each risk. */
export function resolveMatrix(
  settings: Settings,
  options: Omit<ResolveOptions, "avoidFamily"> = {},
): CellResolution[] {
  return [null, ...RISK_LEVELS].flatMap((risk) => resolveRisk(settings, risk, options));
}

/**
 * The family the second reviewer of a dual first review would take now (boros#1533): the review row's pick when it
 * avoids the first reviewer's family, as SessionManager resolves the second reviewer's session (no author, so no review
 * rule). Null when only the first reviewer's family is usable, or when every AI of another family rests: then the first
 * review has one reviewer and no second session starts.
 */
export function secondReviewerFamily(
  settings: Settings,
  risk: Risk,
  firstFamily: string,
  options: Omit<ResolveOptions, "avoidFamily" | "author"> = {},
): string | null {
  const cell = resolveCell(settings, "chew", risk, { ...options, avoidFamily: firstFamily, author: null });
  if (cell.waits) return null;
  const family = settings.ais.find((e) => e.id === cell.pick)?.family ?? null;
  return family !== null && family !== firstFamily ? family : null;
}

/** One line per link the pick passed over, for a session's log: `x (rests until …; lacks sandbox)`. */
export function skippedText(cell: CellResolution): string[] {
  return cell.chain
    .filter((l) => l.state === "skipped")
    .map((l) => `\`${l.ai}\` (${l.rules.map((r) => r.detail).join("; ")})`);
}

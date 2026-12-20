import { z } from "zod";
import { closesLine, ISSUE_CARD_ID, issueNumberOf, issueRepoOf, LEGACY_CARD_ID } from "./card-ref";
import { Effort, type EventName, NotificationLevel, Risk, RuntimeId } from "./settings";
import type { SignalEvidence, SignalSeverity } from "./signals";

export const RepoRef = z.object({
  name: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  path: z.string(),
  github: z.string().regex(/^[\w.-]+\/[\w.-]+$/, "owner/repo"),
});
export type RepoRef = z.infer<typeof RepoRef>;

export const Project = z.object({
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  name: z.string(),
  repos: z.array(RepoRef).min(1),
  board: z.object({ owner: z.string(), number: z.number().int() }).optional(),
});
export type Project = z.infer<typeof Project>;

/** Whether a project has one repository: its cards are then shown as `#12` rather than `repo#12` (boros#848). */
export function isSingleRepo(project: Pick<Project, "repos">): boolean {
  return project.repos.length === 1;
}

export const ProjectRegistry = z.object({ projects: z.array(Project) });
export type ProjectRegistry = z.infer<typeof ProjectRegistry>;

export const CARD_TYPES = ["feat", "fix", "refactor", "chore", "docs", "test", "perf"] as const;
export const CardType = z.enum(CARD_TYPES);
export type CardType = z.infer<typeof CardType>;

/** A reference implementation in another repository, pinned to a commit so the port is reproducible. */
export const Reference = z.object({
  github: z.string().regex(/^[\w.-]+\/[\w.-]+$/, "owner/repo"),
  sha: z.string().regex(/^[0-9a-f]{7,40}$/),
  paths: z.array(z.string()).min(1),
});
export type Reference = z.infer<typeof Reference>;

/** A model the user chose for one card, over what the routing matrix would pick (UI-41). */
export const ModelOverride = z.object({
  runtime: RuntimeId,
  model: z.string().min(1),
  /** Only for a runtime that supports effort levels. */
  effort: Effort.optional(),
});
export type ModelOverride = z.infer<typeof ModelOverride>;

export const CARD_STATUSES = [
  "backlog",
  "ready",
  "in_progress",
  "review",
  "needs_decision",
  "blocked",
  "awaiting_approval",
  /** Approved by the user: the merge runs (rebase, CI, merge). */
  "merging",
  "done",
  "cancelled",
] as const;
export const CardStatus = z.enum(CARD_STATUSES);
export type CardStatus = z.infer<typeof CardStatus>;

/**
 * The lane of a backlog card (ADR 0020): near-term ideas come next, long-term ones some day. A backlog card is a
 * reminder, never picked by the scheduler; the head promotes it to Ready after the interview.
 */
export const BACKLOG_LANES = ["near-term", "long-term"] as const;
export const BacklogLane = z.enum(BACKLOG_LANES);
export type BacklogLane = z.infer<typeof BacklogLane>;

/** A ready card's write scope and acceptance criteria: never empty. Backlog cards may not have them yet. */
export const WriteScope = z.array(z.string()).min(1);
export const Acceptance = z.array(z.string()).min(1);

/** How urgent a card is: the scheduler and the merge queue order cards by it, critical first. */
export const CARD_PRIORITIES = ["critical", "high", "normal", "low"] as const;
export const CardPriority = z.enum(CARD_PRIORITIES);
export type CardPriority = z.infer<typeof CardPriority>;

/** A card's place among cards of the same priority (1 first); null when it has none. */
export const CardRank = z.number().int().positive().nullable();
export type CardRank = z.infer<typeof CardRank>;

/**
 * Where a spec-backed card comes from (ADR 0036): its spec folder (`specs/<NNN>-<name>`) and the phase of that spec's
 * tasks.md it implements (`setup`, `foundational`, `US<n>` or `polish`).
 */
export const CardSpec = z.object({
  dir: z.string().regex(/^specs\/\d{3,}-[a-z0-9]+(-[a-z0-9]+)*$/, "specs/<NNN>-<name>"),
  phase: z.string().regex(/^(setup|foundational|polish|US[1-9]\d*)$/, "setup, foundational, US<n> or polish"),
});
export type CardSpec = z.infer<typeof CardSpec>;

/**
 * The token budget of a card that has none (principle 11: measure, never estimate): spec-backed cards store no budget,
 * and read with this one so no budget alert or overrun ever fires for them.
 */
export const NO_TOKEN_BUDGET = Number.MAX_SAFE_INTEGER;

export const Card = z.object({
  /** Its issue, `<repo>#<number>` (ADR 0035); an `AREA-N` id only in cards stored before that. */
  id: z.string().refine((id) => ISSUE_CARD_ID.test(id) || LEGACY_CARD_ID.test(id), "repo#number or AREA-N"),
  /** The `AREA-N` id the card had before ADR 0035: it still names the card. */
  alias: z.string().regex(LEGACY_CARD_ID).optional(),
  /**
   * Set only on a card being created whose `id` is a provisional handle (boros#850): the backend keeps no other id for
   * it, so its identity is its new issue, `<repo>#<number>`, with no old id in the issue's title or body. Backends
   * never return it.
   */
  issueIdentity: z.literal(true).optional(),
  title: z.string(),
  project: z.string(),
  repo: z.string(),
  type: CardType,
  risk: Risk,
  status: CardStatus,
  version: z.string(),
  /**
   * Optional in the type until the sweep that removes `priorityCritical` (writers may still omit it); parsing fills
   * the default, and storage reads every card through normalizeCardPriority.
   */
  priority: CardPriority.default("normal").optional(),
  rank: CardRank.default(null).optional(),
  /**
   * Derived alias of `priority === "critical"`, kept until a later sweep removes it: storage writes it back from
   * `priority` (normalizeCardPriority). Read `priority` in new code.
   */
  priorityCritical: z.boolean().default(false),
  skills: z.array(z.string()),
  dependsOn: z.array(z.string()),
  consumes: z.array(z.string()),
  produces: z.array(z.string()),
  /** Empty only while the card is in the backlog. */
  writeScope: z.array(z.string()),
  tokenBudget: z.number().int().positive(),
  /** Empty only while the card is in the backlog. */
  acceptance: z.array(z.string()),
  /** What the card is about, in prose. Backlog cards always have one. */
  description: z.string().optional(),
  /** Set while the card is in the backlog (status "backlog"). */
  backlog: BacklogLane.optional(),
  createdAt: z.string(),
  /** Reference implementations the card ports (strike): read-only checkouts pinned to a commit. */
  references: z.array(Reference).default([]),
  /** The model the user pinned for this card; absent = the routing matrix decides. */
  modelOverride: ModelOverride.optional(),
  /**
   * Set on spec-backed cards (ADR 0036): their write scope, dependencies and acceptance come from the spec merged on
   * the default branch, and their issue holds no `boros-card` block.
   */
  spec: CardSpec.optional(),
  issue: z.object({ number: z.number().int(), url: z.string() }).optional(),
  /**
   * Board only, never stored (FIX-69): a Ready card's place in the queue of cards waiting to start (1 starts first)
   * and why it waits there.
   */
  startQueue: z.object({ position: z.number().int().positive(), reason: z.string() }).optional(),
  /** Board only, never stored (FIX-69): when a done or cancelled card was merged or closed, if boros recorded it. */
  doneAt: z.string().optional(),
  /** Board only, never stored (UI-47): how many attempts boros recorded for the card. */
  attemptCount: z.number().int().nonnegative().optional(),
  /**
   * Board only, never stored (UI-47): the last attempt's error, or why a blocked card is blocked. Set only for a card
   * that ran and is not done or cancelled.
   */
  attemptNote: z.string().optional(),
  /** Board only, never stored (UI-47): when the attempt now running started (cards in progress or review). */
  attemptStartedAt: z.string().optional(),
  /** Board only, never stored (UI-47): why the Ready cards are not starting now, from the heart's scheduler decision. */
  startHold: z.string().optional(),
  /**
   * Board only, never stored (UI-54): set on a card in progress or in review that has not moved for a while: why, since
   * when (its last progress), and the card that fixes the cause when there is one. A card whose CI is rerun after
   * failing on GitHub infrastructure shows it at once, also while merging (boros#1450).
   */
  waiting: z.object({ reason: z.string(), since: z.string(), fixedBy: z.string().optional() }).optional(),
});
export type Card = z.infer<typeof Card>;

/** A card's priority fields, as stored. */
export type PriorityFields = Pick<Card, "priority" | "rank" | "priorityCritical">;

/**
 * A card's priority, whichever field set it: `priorityCritical` wins when a writer that only knows it set it
 * (true: critical; false on a critical card: back to normal); a missing priority reads as normal.
 */
export function cardPriority(card: Partial<PriorityFields>): CardPriority {
  if (card.priorityCritical === true) return "critical";
  if (card.priorityCritical === false && card.priority === "critical") return "normal";
  return card.priority ?? "normal";
}

/** The card with `priority` and `rank` set and `priorityCritical` equal to `priority === "critical"`. */
export function normalizeCardPriority<C extends Partial<PriorityFields>>(
  card: C,
): C & { priority: CardPriority; rank: CardRank; priorityCritical: boolean } {
  const priority = cardPriority(card);
  return { ...card, priority, rank: card.rank ?? null, priorityCritical: priority === "critical" };
}

/** The card with a new priority, its alias kept equal: the way new code changes a card's priority. */
export function withCardPriority<C extends Partial<PriorityFields>>(
  card: C,
  priority: CardPriority,
): C & { priority: CardPriority; priorityCritical: boolean } {
  return { ...card, priority, priorityCritical: priority === "critical" };
}

/**
 * A change of a card's priority, as an edit or a head action gives it: `priority` and `rank` (null: no rank), or
 * `priorityCritical` from a writer that only knows the old flag. Absent fields keep the card's own.
 */
export interface PriorityChange {
  priority?: CardPriority | undefined;
  rank?: CardRank | undefined;
  priorityCritical?: boolean | undefined;
}

/**
 * The card with a priority change applied and its fields normalised: `priority` wins over `priorityCritical`, and
 * `priorityCritical: false` on a critical card brings it back to normal.
 */
export function withPriorityChange<C extends Partial<PriorityFields>>(
  card: C,
  change: PriorityChange,
): C & { priority: CardPriority; rank: CardRank; priorityCritical: boolean } {
  const current = cardPriority(card);
  const fromFlag =
    change.priorityCritical === undefined
      ? current
      : change.priorityCritical
        ? "critical"
        : current === "critical"
          ? "normal"
          : current;
  const priority = change.priority ?? fromFlag;
  const rank = change.rank !== undefined ? change.rank : (card.rank ?? null);
  return { ...card, priority, rank, priorityCritical: priority === "critical" };
}

/**
 * A card and its live state, secrets masked (GET /api/cards/:project/:id). Without a fang session every live field
 * is null.
 */
export const CardDetails = z.object({
  card: Card,
  /** The card's latest fang session. */
  fang: z.string().nullable(),
  /** What the fang is waiting for the user to answer. */
  question: z.string().nullable(),
  /** The last failure boros reported in the fang's session. */
  error: z.string().nullable(),
  tokens: z.number().nonnegative().nullable(),
  /** The fang's last report, as "status: summary". */
  report: z.string().nullable(),
  /** Files changed in the card's worktree, committed or not; null when there is no worktree. */
  changedFiles: z.array(z.string()).nullable(),
  /** The card's interview chat with the head (ADR 0027), if it has one. */
  chat: z.string().nullish(),
  /** The card's reviewer (chew) session. */
  review: z.string().nullish(),
});
export type CardDetails = z.infer<typeof CardDetails>;

/** A new card's branch (ADR 0035): `<type>/<issue number>-<slug>`; `<type>/<AREA-N>-<slug>` for an old id. */
export function branchName(card: Pick<Card, "type" | "id" | "title">): string {
  const slug = card.title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .slice(0, 48)
    .replace(/-$/, "");
  return `${card.type}/${issueNumberOf(card.id) ?? card.id}-${slug}`;
}

/**
 * A card's pull request title (ADR 0035): a Conventional Commits title without the card's id, `<type>: <summary>`.
 * The summary is the card's title unless given.
 */
export function pullRequestTitle(card: Pick<Card, "type" | "title">, summary: string = card.title): string {
  return `${card.type}: ${summary}`;
}

/**
 * The `Closes` line of a card's pull request (ADR 0035): `Closes #<number>` when its issue lives in the repository the
 * pull request is opened in, `Closes owner/repo#<number>` otherwise; null when the card has no issue number.
 */
export function closesCardIssue(
  project: Pick<Project, "repos">,
  card: Pick<Card, "id" | "repo" | "issue">,
): string | null {
  const number = card.issue?.number ?? issueNumberOf(card.id);
  if (number === null) return null;
  const github = (name: string | null) => project.repos.find((r) => r.name === name)?.github ?? null;
  const target = github(card.repo);
  if (!target) return `Closes #${number}`;
  const fromUrl =
    /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/\d+/.exec(card.issue?.url ?? "")?.[1] ?? null;
  const issueRepo = github(issueRepoOf(card.id)) ?? fromUrl ?? target;
  return closesLine(issueRepo, target, number);
}

/** boros itself and its prey are registered projects like any other, with stricter risk rules. */
export const BOROS_SLUG = "boros";
export const PREY_SLUG = "boros-prey";

/**
 * The decision ledger (ADR 0025). A fang's question is researched and decided provisionally instead of waiting for
 * the user; every decision, and every decision a fang reports, is a link of its card the user may accept or swap.
 */
export const DECISION_STATUSES = ["provisional", "accepted"] as const;
export const DecisionStatus = z.enum(DECISION_STATUSES);
export type DecisionStatus = z.infer<typeof DecisionStatus>;

export const LEVELS = ["low", "medium", "high"] as const;
export const Confidence = z.enum(LEVELS);
export type Confidence = z.infer<typeof Confidence>;
export const ReversalCost = z.enum(LEVELS);
export type ReversalCost = z.infer<typeof ReversalCost>;

/** A one-way door is hard to undo once taken; a two-way door can be walked back cheaply. */
export const DOOR_TYPES = ["one-way", "two-way"] as const;
export const DoorType = z.enum(DOOR_TYPES);
export type DoorType = z.infer<typeof DoorType>;

/**
 * What an agent attempt is doing, as the supervision layer sees it (HEART-107). Only `stalled` makes the ladder step
 * in; the waiting states never count as a stall.
 */
export const ATTEMPT_STATES = [
  "working",
  "running-tool",
  "waiting-model",
  "waiting-quota",
  "waiting-network",
  "waiting-user",
  "stalled",
] as const;
export const AttemptState = z.enum(ATTEMPT_STATES);
export type AttemptState = z.infer<typeof AttemptState>;

/**
 * The supervision ladder's steps (HEART-107): (a) nudge, (b) kill-and-resume, (c) escalate, and the attempt cap's
 * resume-with-wrap-up. Each step taken is recorded on its attempt.
 */
export const LADDER_STEPS = ["nudge", "kill-and-resume", "resume-with-wrap-up", "escalate"] as const;
export const LadderStep = z.enum(LADDER_STEPS);
export type LadderStep = z.infer<typeof LadderStep>;

/** Where a decision came from: a research session, the judge, a fang's final report, or the user's swap. */
export const DECISION_ORIGINS = ["research", "judge", "report", "swap"] as const;
export const DecisionOrigin = z.enum(DECISION_ORIGINS);
export type DecisionOrigin = z.infer<typeof DecisionOrigin>;

/** A short kebab-case label of what a decision is about, so later decisions of the same kind find it. */
export const DecisionKind = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9-]{0,63}$/, "a short kebab-case label");

export const Decision = z.object({
  id: z.string().regex(/^D-\d+$/),
  project: z.string(),
  card: z.string(),
  kind: DecisionKind,
  question: z.string().min(1),
  options: z.array(z.string().min(1)).min(1),
  choice: z.string().min(1),
  rationale: z.string(),
  sources: z.array(z.string()),
  confidence: Confidence,
  reversalCost: ReversalCost,
  door: DoorType,
  status: DecisionStatus,
  origin: DecisionOrigin,
  /** The decision this one replaced (a swap). */
  supersedes: z.string().nullable(),
  /** The decision that replaced this one; otherwise a swapped record never changes. */
  supersededBy: z.string().nullable(),
  /** The backlog card that implements a swap. */
  swapCard: z.string().nullable().default(null),
  createdAt: z.string(),
});
export type Decision = z.infer<typeof Decision>;

/** How a decision reads in lists: a superseded one is "swapped", whatever its own status was. */
export function decisionState(d: Pick<Decision, "status" | "supersededBy">): DecisionStatus | "swapped" {
  return d.supersededBy ? "swapped" : d.status;
}

/**
 * Card actions a head runs at once (ADR 0026): each one is recorded in the undo log, with the card as it was before,
 * and listed in the project's digest for the user to audit.
 */
export const AUDITED_ACTIONS = [
  "create_cards",
  "promote_card",
  "update_card",
  "cancel_card",
  "close_card",
  "retry_card",
  "reply_fang",
  // A reply to a card's waiting reviewer (HEART-156): like reply_fang, it stays sent.
  "reply_reviewer",
  // One entry for every card it changed (HEART-136): `card` lists their ids, separated by ", ".
  "set_priority",
  // The user's own actions on the sweep ledger from the digest (HEART-126): undone like a head's.
  "promote_sweep_item",
  "drop_sweep_item",
  // Operator actions (ADR 0043, HEART-77). Project-wide ones name the project in `card`.
  "eat",
  "bite",
  "bask",
  "resume_quota",
  "pause_interviews",
  "resume_interviews",
  "skip_interview",
  "requeue_interview",
  // Heart actions (HEART-157): they act on the heart itself; `card` is "heart", `project` the chat's (else boros).
  "restart_heart",
  "update_heart",
  "run_doctor",
  "set_setting",
  // Head memory: `card` names the item, `project` the chat's project (or "global"). Undone from the digest.
  "remember",
  "update",
  "forget",
] as const;
export const AuditedAction = z.enum(AUDITED_ACTIONS);
export type AuditedAction = z.infer<typeof AuditedAction>;

/**
 * Audited actions listed without undo: a reply (to a fang or a reviewer) stays sent, a bitten card is stopped by cancelling it, and quota pauses
 * a resume ended come back by themselves when the quota is used up.
 */
export const IRREVERSIBLE_ACTIONS: readonly AuditedAction[] = [
  "reply_fang",
  "reply_reviewer",
  "bite",
  "resume_quota",
  // A restart, an update or a doctor run cannot be taken back; a setting is set back with another set_setting.
  "restart_heart",
  "update_heart",
  "run_doctor",
  "set_setting",
];

/** One executed head action in the undo log. */
export const UndoEntry = z.object({
  id: z.string().regex(/^U-\d+$/),
  project: z.string(),
  card: z.string(),
  action: AuditedAction,
  /** What the head did, as the user reads it. */
  summary: z.string(),
  /** An IRREVERSIBLE_ACTIONS entry (a reply to a fang or a reviewer, a bite, a quota resume) is listed without undo. */
  undoable: z.boolean(),
  at: z.string(),
  undoneAt: z.string().nullable(),
  /** What the undo did. */
  undoNote: z.string().nullable(),
});
export type UndoEntry = z.infer<typeof UndoEntry>;

/**
 * What a digest lists, in its order: provisional decisions to audit, actions to undo, failures, parked cards, then
 * merged cards (collapsed into one line).
 */
/** `note`: something boros did once that the user should know about (a label migration, ADR 0037). */
export const DIGEST_KINDS = ["decision", "action", "failure", "parked", "note", "merged"] as const;
export const DigestKind = z.enum(DIGEST_KINDS);
export type DigestKind = z.infer<typeof DigestKind>;

export const DigestVerb = z.enum(["accept", "swap", "undo"]);
export type DigestVerb = z.infer<typeof DigestVerb>;

/** An item of a project's digest inbox: open until the user acknowledges it. */
export const DigestItem = z.object({
  id: z.number().int().positive(),
  project: z.string(),
  kind: DigestKind,
  /** The decision (D-n), undo entry (U-n) or card it is about. */
  ref: z.string(),
  card: z.string().nullable(),
  title: z.string(),
  detail: z.string(),
  at: z.string(),
  /** What the user may do besides acknowledging it. */
  verbs: z.array(DigestVerb),
  /** For a decision: the options it may be swapped to. */
  swapOptions: z.array(z.string()),
  /**
   * A provisional decision behind a one-way door or with a high reversal cost (HEART-147): listed before every other
   * item until it is accepted or swapped. Always set by the heart; optional only for older payloads.
   */
  pinned: z.boolean().optional(),
  /** The item left the inbox by expiring (notifications.routineExpiryDays, HEART-80), not by the user. */
  expired: z.boolean().optional(),
});
export type DigestItem = z.infer<typeof DigestItem>;

/** One day of digests: how many were opened, and how many audited decisions were swapped (vetoed). */
export const DigestDay = z.object({
  day: z.string(),
  sent: z.number().int().nonnegative(),
  opened: z.number().int().nonnegative(),
  openRate: z.number().min(0).max(1).nullable(),
  audited: z.number().int().nonnegative(),
  swapped: z.number().int().nonnegative(),
  vetoRate: z.number().min(0).max(1).nullable(),
});
export type DigestDay = z.infer<typeof DigestDay>;

/** An open item of a project's sweep ledger (HEART-108), as the digest lists it. */
export const SweepLedgerItem = z.object({
  id: z.number().int().positive(),
  title: z.string(),
  path: z.string(),
  detail: z.string(),
  kind: z.string(),
  /** The card whose fang found it. */
  card: z.string(),
  /** Why it was swept rather than made a card. */
  reason: z.string(),
  /** How many sweeps failed it. */
  failures: z.number().int().nonnegative(),
  createdAt: z.string(),
});
export type SweepLedgerItem = z.infer<typeof SweepLedgerItem>;

/** How the sweep ledger does (HEART-126): over the last 7 days, and over every sweep. */
export const SweepMetrics = z.object({
  /** Items recorded in the last 7 days. */
  findings: z.number().int().nonnegative(),
  /** Cards merged in the last 7 days. */
  merged: z.number().int().nonnegative(),
  /** findings / merged; null with no merge. */
  findingsPerMergedCard: z.number().nonnegative().nullable(),
  /** Sweep cards that took items. */
  sweeps: z.number().int().nonnegative(),
  /** Items those sweep cards took, each counted with its last sweep. */
  sweptItems: z.number().int().nonnegative(),
  /** sweptItems / sweeps; null before any sweep. */
  itemsPerSweep: z.number().nonnegative().nullable(),
  /** Items that ended: done, obsolete or promoted. */
  ended: z.number().int().nonnegative(),
  obsolete: z.number().int().nonnegative(),
  /** obsolete / ended; null while none ended. */
  obsoleteShare: z.number().min(0).max(1).nullable(),
});
export type SweepMetrics = z.infer<typeof SweepMetrics>;

/** The digest's sweep section (HEART-126): the open ledger, each item promotable or droppable, and its metrics. */
export const DigestSweep = z.object({
  open: z.array(SweepLedgerItem),
  metrics: SweepMetrics,
});
export type DigestSweep = z.infer<typeof DigestSweep>;

/** POST /api/projects/:slug/sweep/:item/drop: why the item is no longer worth fixing. */
export const DropSweepItemRequest = z.object({ reason: z.string().trim().min(1).max(500) });
export type DropSweepItemRequest = z.infer<typeof DropSweepItemRequest>;

/** One Ready card on the critical path of the digest's Grooming section (boros#1190, ADR 0104). */
export const CriticalPathEntry = z.object({
  /** 1 for the card the scheduler starts first. */
  rank: z.number().int().positive(),
  card: z.string(),
  title: z.string(),
  /** How many open cards depend on it, directly or transitively. */
  unblocks: z.number().int().nonnegative(),
  /** Why it cannot start yet; empty: it can. */
  waitsFor: z.array(z.string()),
});
export type CriticalPathEntry = z.infer<typeof CriticalPathEntry>;

export const Digest = z.object({
  project: z.string(),
  /** Open items, in the digest's order. */
  items: z.array(DigestItem),
  /** Why Ready cards did not run. */
  idle: z.array(z.string()),
  /** Quota of each runtime, one line each. */
  quota: z.array(z.string()),
  /** The last days, newest first. */
  stats: z.array(DigestDay),
  /** The latest digest sent for the project has not been opened yet. */
  unopened: z.boolean(),
  /** The sweep ledger (HEART-126); absent from a heart that has none. */
  sweep: DigestSweep.optional(),
  /**
   * The weekly summary of old provisional decisions (HEART-147): on the first digest sent at least 7 days after the
   * previous summary, the open decision items whose decision is older than a week; null on other digests.
   */
  oldProvisional: z
    .object({ count: z.number().int().positive(), items: z.array(z.number().int().positive()) })
    .nullable()
    .optional(),
  /** The project has one repository: its card ids read `#12` in the digest's text (boros#848); absent: `repo#12`. */
  singleRepo: z.boolean().optional(),
  /** The Grooming section (boros#1190): the ids of the open items grooming left, and the critical path. */
  grooming: z
    .object({ items: z.array(z.number().int().positive()), criticalPath: z.array(CriticalPathEntry) })
    .optional(),
});
export type Digest = z.infer<typeof Digest>;

/** POST /api/projects/:slug/digest/ack: some items, or every open one. */
export const AcknowledgeDigestRequest = z.object({
  items: z.union([z.literal("all"), z.array(z.number().int().positive()).min(1)]),
});
export type AcknowledgeDigestRequest = z.infer<typeof AcknowledgeDigestRequest>;

/** POST /api/projects/:slug/digest/accept (HEART-147): accept the decisions of these open items at once. */
export const AcceptDigestRequest = z.object({ items: z.array(z.number().int().positive()).min(1) });
export type AcceptDigestRequest = z.infer<typeof AcceptDigestRequest>;

/** What the Inbox filters notifications by. */
export const NOTIFICATION_KINDS = ["needs_you", "failures", "digest", "progress", "system"] as const;
export const NotificationKind = z.enum(NOTIFICATION_KINDS);
export type NotificationKind = z.infer<typeof NotificationKind>;

/** The kind of every event; a new event must be given one. */
export const NOTIFICATION_KIND_OF: Record<EventName, NotificationKind> = {
  "head.question": "needs_you",
  "card.needs_decision": "needs_you",
  "card.research_request": "needs_you",
  "card.high_risk_approval": "needs_you",
  "card.one_way_door": "needs_you",
  "version.ready_to_shed": "needs_you",
  "brain.update_available": "needs_you",
  "card.blocked": "failures",
  "heart.problem": "failures",
  "machine.problem": "failures",
  "disk.low": "failures",
  "main.red": "failures",
  "breaker.opened": "failures",
  "digest.ready": "digest",
  "card.started": "progress",
  "card.pr_opened": "progress",
  "card.review_changes": "progress",
  "card.finished": "progress",
  "card.handoff": "progress",
  "eat.started": "progress",
  "eat.paused": "progress",
  "eat.resumed": "progress",
  "eat.finished": "progress",
  "lick.finished": "progress",
  "feasting.started": "progress",
  "feasting.finished": "progress",
  "card.budget_alert": "system",
  "usage.50": "system",
  "usage.75": "system",
  "usage.90": "system",
  "usage.weekly_reserve": "system",
  "usage.reset": "system",
  "disk.cleaned": "system",
};

export const NOTIFICATION_STATES = ["unread", "read"] as const;
export const NotificationState = z.enum(NOTIFICATION_STATES);
export type NotificationState = z.infer<typeof NotificationState>;

/** A notification of the Inbox. */
export const InboxNotification = z.object({
  id: z.string(),
  event: z.string(),
  kind: NotificationKind,
  level: NotificationLevel,
  title: z.string(),
  body: z.string(),
  url: z.string().nullable(),
  /** The project its link points into, when it points into one. */
  project: z.string().nullable(),
  read: z.boolean(),
  pushed: z.boolean(),
  at: z.string(),
});
export type InboxNotification = z.infer<typeof InboxNotification>;

/** GET /api/inbox: the filters, and the cursor of the page to continue from. */
export const InboxQuery = z.object({
  kind: NotificationKind.optional(),
  state: NotificationState.optional(),
  project: z.string().min(1).max(100).optional(),
  before: z.string().min(1).max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
export type InboxQuery = z.infer<typeof InboxQuery>;

/**
 * One page, newest first. Each filter's counts apply the other two filters, so an option's count is what picking it
 * would list; `all` is the count without that filter.
 */
export const InboxPage = z.object({
  items: z.array(InboxNotification),
  /** Pass as `before` for the next page; null on the last one. */
  next: z.string().nullable(),
  counts: z.object({
    kind: z.record(z.string(), z.number().int().nonnegative()),
    state: z.record(z.string(), z.number().int().nonnegative()),
    project: z.record(z.string(), z.number().int().nonnegative()),
  }),
});
export type InboxPage = z.infer<typeof InboxPage>;

/**
 * Where an incident is (HEART-98): `open` when a detector's signal opened it, `mitigating` while something acts on it,
 * `mitigated` once that action is done, and `resolved` once its detector stayed quiet for `incidents.quietMinutes`.
 * `resolved` is final: the same problem later is a new incident.
 */
export const INCIDENT_STATES = ["open", "mitigating", "mitigated", "resolved"] as const;
export const IncidentState = z.enum(INCIDENT_STATES);
export type IncidentState = z.infer<typeof IncidentState>;

/** One open problem of boros, opened from a detector's signal (HEART-98) and deduplicated by its key. */
export interface Incident {
  id: number;
  /** The detector whose signal opened it. */
  detector: string;
  /** The signal's dedup key: one incident is open at most per detector and key. */
  key: string;
  /** The project's slug; "" for boros as a whole. */
  project: string;
  card: string | null;
  severity: SignalSeverity;
  /** The latest signal's one-line summary. */
  summary: string;
  /** The latest signal's evidence. */
  evidence: SignalEvidence;
  state: IncidentState;
  /** How many times the problem occurred while this incident was not resolved: 1 when it opens. */
  count: number;
  openedAt: string;
  /** When a detector last saw the problem. */
  lastSeenAt: string;
  /** Since when its detector has been quiet; null while the problem is seen. */
  quietSince: string | null;
  resolvedAt: string | null;
}

/** Why nothing runs although a card is Ready, as the heart's scheduler decides it (UI-49). */
export const IDLE_REASON_KINDS = ["quota", "update", "offline", "eat_stopped"] as const;
export type IdleReasonKind = (typeof IDLE_REASON_KINDS)[number];

/** `label` is the short text of the header; `detail` is its tooltip. */
export interface IdleReason {
  kind: IdleReasonKind;
  label: string;
  detail: string;
}

/**
 * What the heart narrates about an event of its log (boros#314): what happened, why, and what boros did or will do.
 * One narration per event; `group` joins the routine events of one project and hour, so the user reads one story
 * for them. `source` says who wrote the text: the writing role, or the fixed English template when it failed.
 */
export const Narration = z.object({
  id: z.number().int().positive(),
  /** The `seq` of the event it narrates: unique, so a replayed event narrates nothing twice. */
  event: z.number().int().positive(),
  project: z.string(),
  card: z.string().nullable(),
  kind: z.string().min(1),
  /** `<project>:<hour>` for routine events, `event:<seq>` for one that stands alone. */
  group: z.string().min(1),
  language: z.string().min(2),
  what: z.string().min(1),
  why: z.string().min(1),
  did: z.string().min(1),
  source: z.enum(["role", "template"]),
  at: z.iso.datetime(),
});
export type Narration = z.infer<typeof Narration>;

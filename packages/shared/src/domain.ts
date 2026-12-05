import { z } from "zod";
import { Risk } from "./settings";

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

export const CARD_STATUSES = [
  "backlog",
  "ready",
  "in_progress",
  "review",
  "needs_decision",
  "blocked",
  "awaiting_approval",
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

export const Card = z.object({
  id: z.string().regex(/^[A-Z][A-Z0-9]*-\d+$/),
  title: z.string(),
  project: z.string(),
  repo: z.string(),
  type: CardType,
  risk: Risk,
  status: CardStatus,
  version: z.string(),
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
  issue: z.object({ number: z.number().int(), url: z.string() }).optional(),
});
export type Card = z.infer<typeof Card>;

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
});
export type CardDetails = z.infer<typeof CardDetails>;

/** Branch name per decision G3: <type>/<card-id>-<slug>. */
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
  return `${card.type}/${card.id}-${slug}`;
}

/** boros itself and its prey are registered projects like any other, with stricter risk rules. */
export const BOROS_SLUG = "boros";
export const PREY_SLUG = "boros-prey";

/** Areas of the boros repository whose cards are always high risk (decision 10). */
export const BOROS_SENSITIVE_PATHS = [
  "brain/constitution.md",
  "brain/defaults.yaml",
  "apps/heart/src/sandbox/**",
  "apps/heart/src/scheduler/**",
  "apps/heart/src/merge/**",
  "packages/shared/src/settings.ts",
] as const;

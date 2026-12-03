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
  writeScope: z.array(z.string()).min(1),
  tokenBudget: z.number().int().positive(),
  acceptance: z.array(z.string()).min(1),
  createdAt: z.string(),
  /** Reference implementations the card ports (strike): read-only checkouts pinned to a commit. */
  references: z.array(Reference).default([]),
  issue: z.object({ number: z.number().int(), url: z.string() }).optional(),
});
export type Card = z.infer<typeof Card>;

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

/** BOROS itself and its catalog are registered projects like any other, with stricter risk rules. */
export const BOROS_SLUG = "boros";
export const CATALOG_SLUG = "boros-catalog";

/** Areas of the BOROS repository whose cards are always high risk (decision 10). */
export const BOROS_SENSITIVE_PATHS = [
  "brain/constitution.md",
  "brain/defaults.yaml",
  "apps/heart/src/sandbox/**",
  "apps/heart/src/scheduler/**",
  "apps/heart/src/merge/**",
  "packages/shared/src/settings.ts",
] as const;

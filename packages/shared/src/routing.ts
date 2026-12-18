import { z } from "zod";
import { UsageWindow } from "./protocol";
import { AiEntry, AuthKind, Effort, Risk, Role, RoutingMatrix, RuntimeId } from "./settings";

/**
 * The routing matrix API (ADR 0056): GET /api/routing, POST /api/routing/preview and POST /api/routing/explain. Every
 * cell's pick comes from the resolver the sessions use, with the reason for every link it skipped.
 */

/**
 * Why a link of a chain is skipped. Each one changes a cell's pick, so each one is shown in the cell:
 * `unknown` the id is not in the catalogue, `disabled` its runtime is off, `capability` it lacks what the role needs,
 * `isolation` an executor role on a runtime that failed the isolation test, `not_installed` its runtime is not on
 * this Mac, `resting` it rests after an availability failure, `family` a review skipping the author's model family.
 */
export const SKIP_RULES = [
  "unknown",
  "disabled",
  "capability",
  "isolation",
  "not_installed",
  "resting",
  "family",
] as const;
export const SkipRule = z.enum(SKIP_RULES);
export type SkipRule = z.infer<typeof SkipRule>;

export const LinkRule = z.object({
  rule: SkipRule,
  /** What the rule saw, in words (e.g. `rests until 14:05`, `lacks sandbox`). */
  detail: z.string(),
});
export type LinkRule = z.infer<typeof LinkRule>;

/**
 * One link of a chain, as the resolver saw it: `picked` plays the role, `skipped` was passed over for its rules,
 * `fallback` comes after the pick (used only when the earlier links become unavailable).
 */
export const ChainLink = z.object({
  ai: z.string(),
  runtime: RuntimeId.nullable(),
  model: z.string().nullable(),
  family: z.string().nullable(),
  effort: Effort.nullable(),
  state: z.enum(["picked", "skipped", "fallback"]),
  /** Every rule that applies to this link; for a picked link, the rules it was picked in spite of (resting). */
  rules: z.array(LinkRule),
});
export type ChainLink = z.infer<typeof ChainLink>;

/** One cell (role × risk; risk null = the row default) as the resolver resolves it now. */
export const CellResolution = z.object({
  role: Role,
  risk: Risk.nullable(),
  /** `cell`: set here; `row`: inherited from the row default. */
  source: z.enum(["cell", "row"]),
  alternateFamily: z.boolean(),
  /** The family a review avoided (the author's), when the row alternates and an author is known. */
  avoidFamily: z.string().nullable(),
  chain: z.array(ChainLink),
  /** The AI that plays the role; null when no link is usable. */
  pick: z.string().nullable(),
  /** The pick rests too: every usable link rests and the work waits on the first. */
  waits: z.boolean(),
  /** The pick is of the author's family: no usable link of another family. */
  sameFamily: z.boolean(),
  /**
   * The review rule (#1280) that matched this review: `applied` when its preferred AI took the work, otherwise
   * `fallback` says why it could not and the chain decided. Absent when no rule matched.
   */
  rule: z
    .object({
      name: z.string(),
      prefers: z.string(),
      applied: z.boolean(),
      fallback: z.string().nullable(),
    })
    .optional(),
});
export type CellResolution = z.infer<typeof CellResolution>;

const Quota = z.object({ session: UsageWindow, weekly: UsageWindow }).nullable();

/** A runtime as the AI page's Tools tab shows it. */
export const RuntimeTool = z.object({
  runtime: RuntimeId,
  enabled: z.boolean(),
  installed: z.boolean(),
  version: z.string().nullable(),
  detail: z.string(),
  /** `failed`: an AI of this runtime rests after a failed login; `unknown`: not installed. */
  login: z.enum(["ok", "failed", "unknown"]),
  /** Passed the isolation test: may run executor roles (fang, handoff). */
  isolated: z.boolean(),
  authKind: AuthKind,
  setup: z
    .array(
      z.object({
        step: z.enum(["install", "login", "isolate", "enable"]),
        done: z.boolean(),
        action: z.string().min(1),
      }),
    )
    .optional(),
  nextStep: z.string().nullable().optional(),
  quota: Quota.optional(),
  quotaPlain: z.string().optional(),
  modelsSource: z.enum(["reported", "configured"]).optional(),
  models: z.array(z.string()),
});
export type RuntimeTool = z.infer<typeof RuntimeTool>;

export const AiHealth = z.object({
  state: z.enum(["ok", "resting", "disabled", "not_installed", "not_isolated"]),
  /** Until when it rests; null when it does not. */
  restingUntil: z.string().nullable(),
});
export type AiHealth = z.infer<typeof AiHealth>;

export const CatalogueAi = z.object({
  ai: AiEntry,
  health: AiHealth,
  /** Its runtime's quota windows; null when the runtime reports none. */
  quota: Quota,
  plain: z.string().min(1).optional(),
  action: z.string().min(1).optional(),
});
export type CatalogueAi = z.infer<typeof CatalogueAi>;

/** An AI that `Add AI` may create: an installed runtime paid by subscription or run locally, and one of its models. */
export const AddableAi = z.object({ runtime: RuntimeId, model: z.string(), authKind: AuthKind });
export type AddableAi = z.infer<typeof AddableAi>;

/** Roles no session works on a card as: there is nothing to measure for them. */
export const ROLES_WITHOUT_CARD_DATA: readonly Role[] = ["interview", "handoff", "mechanical"];

/** How an AI of the catalogue did in a role over the last 30 days, by its (runtime, model). */
export const AiPerformance = z.object({
  ai: z.string(),
  runtime: RuntimeId,
  model: z.string(),
  role: Role,
  /** Share of finished attempts that succeeded; null below 3 of them. */
  successRate: z.number().min(0).max(1).nullable(),
  /** Its cost in the role per merged card it took part in; null when unknown or none merged. */
  costPerMergedCardUsd: z.number().min(0).nullable(),
  /** Finished attempts. */
  samples: z.number().int().min(0),
});
export type AiPerformance = z.infer<typeof AiPerformance>;

/** GET /api/routing */
export const RoutingState = z.object({
  revision: z.string().optional(),
  matrix: RoutingMatrix,
  catalogue: z.array(CatalogueAi),
  runtimes: z.array(RuntimeTool),
  addable: z.array(AddableAi),
  /** Every cell of the matrix as it resolves now. */
  cells: z.array(CellResolution),
  /**
   * The measured figures of each AI, for each role whose cells name it. The API always sends them; optional because
   * the resolver's own state is built without measuring.
   */
  performance: z.array(AiPerformance).optional(),
});
export type RoutingState = z.infer<typeof RoutingState>;

/** POST /api/routing/preview: a draft matrix (and catalogue), resolved without saving it. */
export const RoutingPreviewRequest = z.object({
  matrix: RoutingMatrix,
  ais: z.array(AiEntry).min(1).optional(),
});
export type RoutingPreviewRequest = z.infer<typeof RoutingPreviewRequest>;

/** A role and risk left with no usable AI: saving asks the user to confirm. */
export const UnusableCell = z.object({ role: Role, risk: Risk.nullable() });
export type UnusableCell = z.infer<typeof UnusableCell>;

export const RoutingPreview = z.object({
  cells: z.array(CellResolution),
  unusable: z.array(UnusableCell),
  /** The figures for the draft's cells, as in GET /api/routing. */
  performance: z.array(AiPerformance).optional(),
});
export type RoutingPreview = z.infer<typeof RoutingPreview>;

/** POST /api/routing/explain: 'Who takes this?' for a card, or for a risk. */
export const RoutingExplainRequest = z.union([
  z.object({ project: z.string().min(1), card: z.string().min(1) }),
  z.object({ risk: Risk }),
]);
export type RoutingExplainRequest = z.infer<typeof RoutingExplainRequest>;

export const RoutingExplanation = z.object({
  risk: Risk,
  /** One cell per role, at the card's risk. */
  roles: z.array(CellResolution),
});
export type RoutingExplanation = z.infer<typeof RoutingExplanation>;

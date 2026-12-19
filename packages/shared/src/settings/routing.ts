import { z } from "zod";
import { Effort, Risk, Role, RuntimeId, Tier } from "./common";
import { aiId } from "./fields";

/** An entry of the old per-role matrix (before ADR 0031): still accepted in settings files and converted on load. */
export const RoleAssignment = z.object({
  runtime: RuntimeId,
  tier: Tier,
  /** A model chosen for this action; absent = the tier's model. */
  model: z.string().trim().min(1).optional(),
  /** The effort for this action; absent = the runtime's default. Ignored by runtimes without effort support. */
  effort: Effort.optional(),
  /** Only for cards of these risk levels. Empty or absent = all. */
  risks: z.array(Risk).optional(),
});
export type RoleAssignment = z.infer<typeof RoleAssignment>;

/** An ordered list of AI ids: the first usable one plays the role, the next ones are its fallbacks. */
export const RoutingChain = z.array(aiId);
export type RoutingChain = z.infer<typeof RoutingChain>;

/**
 * One role's row of the routing matrix (ADR 0056): its default chain (also used for work without a card risk), a
 * chain per risk (null: inherited from the row default) and whether a review avoids the author's model family.
 */
export const RoutingRow = z.object({
  default: RoutingChain.min(1),
  low: RoutingChain.min(1).nullable(),
  medium: RoutingChain.min(1).nullable(),
  high: RoutingChain.min(1).nullable(),
  /** Prefer an AI of another family than the author's (the fang's): explicit, never implied by the role. */
  alternateFamily: z.boolean(),
});
export type RoutingRow = z.infer<typeof RoutingRow>;

/** The `scope` row when a matrix predates it (FIX-234): mechanical scope questions go to cheap models. */
export const SCOPE_ROW_DEFAULT: RoutingRow = {
  default: ["claude-haiku", "claude-sonnet"],
  low: null,
  medium: null,
  high: null,
  alternateFamily: false,
};

/** The `operator` row when a matrix predates it (HEART-130): the head's judgement, as the head's default chain. */
export const OPERATOR_ROW_DEFAULT: RoutingRow = {
  default: ["claude-opus", "codex"],
  low: null,
  medium: null,
  high: null,
  alternateFamily: false,
};

/** Rows a matrix written before their role existed lacks, filled with their defaults. */
const ADDED_ROWS: ReadonlyArray<readonly [Role, RoutingRow]> = [
  ["scope", SCOPE_ROW_DEFAULT],
  ["operator", OPERATOR_ROW_DEFAULT],
];

export const RoutingMatrix = z.preprocess(
  (value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value;
    const missing = ADDED_ROWS.filter(([role]) => !(role in value));
    return missing.length === 0 ? value : { ...value, ...Object.fromEntries(missing) };
  },
  z.record(Role, RoutingRow),
);
export type RoutingMatrix = z.infer<typeof RoutingMatrix>;

/** The chain a role uses at a risk, and whether it is set in its cell or inherited from the row default. */
export function chainFor(
  row: RoutingRow,
  risk: Risk | null,
): { chain: RoutingChain; source: "cell" | "row" } {
  const cell = risk === null ? null : row[risk];
  return cell ? { chain: cell, source: "cell" } : { chain: row.default, source: "row" };
}

const RISK_RANK: Record<Risk, number> = { low: 0, medium: 1, high: 2 };

/** Whether an entry with this ceiling may take work of this risk (no risk: any ceiling). */
export function withinCeiling(ceiling: Risk, risk: Risk | null): boolean {
  return risk === null || RISK_RANK[ceiling] >= RISK_RANK[risk];
}

/** Which implementer a review rule matches: every field set must equal the fang's AI. */
export const ReviewRuleImplementer = z
  .object({
    runtime: RuntimeId.optional(),
    model: z.string().trim().min(1).optional(),
    family: z.string().trim().min(1).optional(),
  })
  .refine((m) => m.runtime !== undefined || m.model !== undefined || m.family !== undefined, {
    message: "a review rule must match the implementer by runtime, model or family",
  });
export type ReviewRuleImplementer = z.infer<typeof ReviewRuleImplementer>;

/**
 * A review routing rule (#1280): a review of work by a matching implementer, on a card of one of `risks`, goes first
 * to the catalogue's AI that plays `prefer` (its runtime and model, and effort when set). When no such AI is in the
 * catalogue or it cannot take the work (resting after a used-up quota, its runtime off or not installed), the review
 * goes down the row's chain as usual and the session's routing note says why.
 */
export const ReviewRule = z.object({
  implementer: ReviewRuleImplementer,
  risks: z.array(Risk).min(1),
  prefer: z.object({
    runtime: RuntimeId,
    model: z.string().trim().min(1),
    effort: Effort.optional(),
  }),
  /**
   * Also keep the row's family rule: skip the preferred AI when it is of the implementer's family. Off by default: the
   * rule names its reviewer on purpose.
   */
  otherFamily: z.boolean().default(false),
});
export type ReviewRule = z.infer<typeof ReviewRule>;

/** `routing`: who plays each role at each risk. */
export const routingSection = z.object({
  /** How long an AI that failed for availability rests when its runtime gives no reset time. */
  cooldownMinutes: z.number().positive(),
  /** Who plays each role at each risk, in order (ADR 0056). */
  matrix: RoutingMatrix,
  /**
   * Review routing rules by name (#1280), tried in order; the first that matches a review decides it. A rule set to
   * null is removed (a settings file overrides the defaults key by key, so null is how it drops a default rule).
   */
  reviewRules: z.record(z.string().trim().min(1), ReviewRule.nullable()).default({}),
});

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

export const RoutingMatrix = z.preprocess(
  (value) =>
    value && typeof value === "object" && !Array.isArray(value) && !("scope" in value)
      ? { ...value, scope: SCOPE_ROW_DEFAULT }
      : value,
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

/** `routing`: who plays each role at each risk. */
export const routingSection = z.object({
  /** How long an AI that failed for availability rests when its runtime gives no reset time. */
  cooldownMinutes: z.number().positive(),
  /** Who plays each role at each risk, in order (ADR 0056). */
  matrix: RoutingMatrix,
});

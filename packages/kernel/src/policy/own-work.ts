import type { Tier } from "../work/risk.ts";
import { isAtLeast } from "../work/risk.ts";
import type { Policy } from "./policy.ts";

/** Every tier is at least this one, so a review that starts here reads every change. */
const EVERY_TIER: Tier = "T0";

/** The highest tier that work boros asked of itself may enter the trunk on, whatever the owner allows the rest. */
const MOST_AUTONOMY: Tier = "T2";

/** The tier of a change that touches what judges it, in work that boros asked of itself: one that only its owner lets in. */
const TIER_OF_JUDGES: Tier = "T3";

/**
 * The policy that a stream is held to when boros opened it for itself, made from the policy of the
 * owner. It only tightens: boros may tighten its own limits and never loosens them, and nothing it
 * proposes may be the one to say how it is judged.
 * - Every change is read by the reviewer before the trunk, whatever its tier.
 * - A change that touches what decides how a change is checked, or what tells an agent how to
 *   work, is of the highest tier, and that tier is never one that boros takes into the trunk by
 *   itself: the stream ends parked, and only the owner lets its change in.
 */
export function policyOfOwnWork(policy: Policy): Policy {
  const { risk } = policy;
  return {
    ...policy,
    review: { ...policy.review, fromTier: EVERY_TIER },
    risk: {
      ...risk,
      autonomy: isAtLeast(risk.autonomy, MOST_AUTONOMY) ? MOST_AUTONOMY : risk.autonomy,
      judges: { ...risk.judges, tier: TIER_OF_JUDGES },
    },
  };
}

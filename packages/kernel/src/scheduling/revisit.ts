import type { Policy } from "../policy/policy.ts";
import { type Instant, InstantSchema } from "../shared/instant.ts";
import { MS_PER_MINUTE } from "../shared/units.ts";
import type { ParkReason } from "../work/plan.ts";

/**
 * The reasons a stream stops that say nothing of its work: something it needed failed, and may
 * well work the next time. Every other reason is a judgement of the work, or a word of its owner,
 * and waiting changes neither.
 */
const PASSING: ReadonlySet<ParkReason> = new Set(["effect_failed", "planning_failed", "review_failed"]);

/** Whether a stream that stopped for this reason may go on once what failed is back: the reason says nothing of its work. */
export function isPassing(reason: ParkReason): boolean {
  return PASSING.has(reason);
}

/** A stream that stopped: why, when, and how many times boros already took it up again by itself. */
export type Stopped = {
  readonly reason: ParkReason;
  readonly at: Instant;
  readonly revisits: number;
};

/**
 * The instant from which boros takes a stopped stream up again by itself. Nothing when it does
 * not: the stream stopped for a reason that waiting does not change, or boros already took it up
 * as many times as the policy says. Nobody is asked either way: a stream that is left stopped says
 * why in the summary of the work.
 */
export function revisitAt(stopped: Stopped, policy: Policy): Instant | undefined {
  if (!isPassing(stopped.reason)) return undefined;
  if (stopped.revisits >= policy.revisit.times) return undefined;
  return InstantSchema.parse(stopped.at + policy.revisit.afterMinutes * MS_PER_MINUTE);
}

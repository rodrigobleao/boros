import type { Actor } from "../envelope/actor.ts";
import type { Policy } from "../policy/policy.ts";
import { type Instant, InstantSchema } from "../shared/instant.ts";
import { MS_PER_MINUTE } from "../shared/units.ts";
import type { StreamEvent } from "../work/events.ts";
import type { ParkReason } from "../work/plan.ts";

/**
 * The reasons a stream stops that say nothing of its work: something it needed failed, and may
 * well work the next time. Every other reason is a judgement of the work, or a word of its owner,
 * and waiting changes neither.
 */
const PASSING: ReadonlySet<ParkReason> = new Set([
  "effect_failed",
  "planning_failed",
  "review_failed",
  "runs_without_turn",
]);

/** Whether a stream that stopped for this reason may go on once what failed is back: the reason says nothing of its work. */
export function isPassing(reason: ParkReason): boolean {
  return PASSING.has(reason);
}

/**
 * The events that say a stream moved on. Each starts the count of revisits over, so that an outage
 * today does not use up what answers an outage next week. What a revisit can repeat without moving
 * the work is left out on purpose, such as `ChangeRecorded`, `GatesPassed` or `StreamRebased` while
 * the stream enters the trunk: a stream whose forge stays away would otherwise be taken up for ever.
 * A `StreamResumed` is progress too when its owner took the stream up, and is weighed apart for that.
 */
const PROGRESS: ReadonlySet<StreamEvent["type"]> = new Set([
  // A plan is new work to do, whatever stopped the old one.
  "StreamPlanned",
  // A plan of what is left is another way through, made after the work was looked at again.
  "StreamReplanned",
  // A step sealed is work that is done and stays done, which no revisit repeats.
  "StepSealed",
]);

/** What the count of revisits reads of an event of a stream: what happened, and who was behind it. */
export type Happened = {
  readonly body: { readonly type: StreamEvent["type"] };
  readonly meta: { readonly actor: Actor };
};

/** Whether an event says the stream moved on. Its owner taking it up is a word that boros heeds as new. */
function isProgress({ body, meta }: Happened): boolean {
  if (body.type === "StreamResumed") return meta.actor.kind !== "system";
  return PROGRESS.has(body.type);
}

/**
 * How many times boros took a stream up again by itself since the stream last made progress: the
 * count starts over at a new plan, at a step sealed and when its owner takes it up.
 */
export function revisitsSinceProgress(history: readonly Happened[]): number {
  let revisits = 0;
  for (const event of history) {
    if (isProgress(event)) revisits = 0;
    else if (event.body.type === "StreamResumed") revisits += 1;
  }
  return revisits;
}

/**
 * A stream that stopped: why, when, and how many times boros already took it up again by itself
 * since it last made progress.
 */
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

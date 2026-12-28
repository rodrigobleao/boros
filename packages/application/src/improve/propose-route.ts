import {
  type Hold,
  holdOfPostponedRoute,
  holdOn,
  type Instant,
  InstantSchema,
  movedAfter,
  type Route,
  rememberLatestHold,
  type Start,
} from "@boros/kernel";
import type { RunEnding } from "../agent/run-contract.ts";

/**
 * Which route each run of a round of proposals is asked of, by the rule that a review or a
 * diagnosis follows when it is put off. It is read from the endings of the runs before it and from
 * no clock, so a process that finds the runs of a round again finds the same route for each.
 */

/** When a runtime that gave no instant takes work again, as far as a round knows. */
// why: nothing says how long to wait for it; held by "waits for no route whose runtime gave no instant: its own is asked again at the next look"
const NOT_WAITED_FOR = InstantSchema.parse(0);

/** Who a run of a round is asked of, the route that one stands in for, and the holds that the round learnt before it. */
export type Asking = Start & { readonly holds: readonly Hold[] };

/** What follows a run that gave no answer. */
export type Following = {
  readonly asking: Asking;
  /** Where the round goes from the route that was asked: to the other one, or back to its own. Nothing when it stays. */
  readonly moved: Start | undefined;
  /** Until when the route asked next is held, as the round knows. Nothing when no hold of it is known. */
  readonly until: Instant | undefined;
};

/**
 * Who is asked after a run that gave no answer. A run that failed is asked again of the same route.
 * One that its runtime put off is followed by one on the route, of the two of the proposer, whose
 * hold ends first, and a proposer that names one route alone waits for that one.
 */
export function askingAfterUnansweredRun(
  asking: Asking,
  ending: RunEnding,
  whileHeld: Route | undefined,
): Following {
  if (ending.kind !== "postponed") return { asking, moved: undefined, until: undefined };
  const refused = holdOfPostponedRoute(asking.route, { ...ending, until: ending.until ?? NOT_WAITED_FOR });
  const holds = rememberLatestHold(asking.holds, refused);
  const moved = movedAfter(asking.route, asking.standsInFor, whileHeld, holds);
  const next = { ...(moved ?? asking), holds };
  return { asking: next, moved, until: holdOn(holds, next.route)?.until };
}

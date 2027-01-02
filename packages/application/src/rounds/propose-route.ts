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

// why: nothing says how long to wait for it; held by "waits for no route whose runtime gave no instant: its own is asked again at the next look"
export const NOT_WAITED_FOR = InstantSchema.parse(0);

export type Asking = Start & { readonly holds: readonly Hold[] };

export type Following = {
  readonly asking: Asking;
  readonly moved: Start | undefined;
  readonly until: Instant | undefined;
};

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

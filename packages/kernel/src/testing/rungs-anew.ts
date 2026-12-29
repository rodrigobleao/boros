import type { ParkReason } from "../plan/plan.ts";
import type { StreamEvent } from "../state/events.ts";
import { stoppedFor } from "../state/state.ts";
import type { Turn } from "./walk.ts";

const USED_UP: readonly ParkReason[] = [
  "attempts_exhausted",
  "out_of_reach",
  "budget_exhausted",
  "review_not_converging",
  "broken_after_rebase",
];

export function isGivenEveryRungAnew(turn: Turn, event: StreamEvent): boolean {
  if (event.type === "StreamReplanned" || event.type === "AnalystSaidGoOnAtLadderEnd") return true;
  const { before } = turn;
  return event.type === "StreamResumed" && before.status === "parked" && USED_UP.includes(stoppedFor(before));
}

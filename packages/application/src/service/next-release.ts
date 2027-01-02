import {
  type Instant,
  nextRelease,
  type Policy,
  type StreamSnapshot,
  selectSessionsToEnd,
  selectStartable,
} from "@boros/kernel";
import type { WhoTakesPlaces } from "../places/sessions-to-end.ts";

type StreamsThatWait = {
  readonly open: readonly StreamSnapshot[];
  readonly goingOn: readonly StreamSnapshot[];
  readonly taking: Pick<WhoTakesPlaces, "atWork" | "takingNoPlace">;
};

export function listNextReleasesForWork(
  policy: Policy,
  { open, goingOn, taking: { atWork, takingNoPlace } }: StreamsThatWait,
  since: Instant,
): Instant[] {
  const places = policy.maxConcurrentStreams;
  const letsNothingStart = (release: Instant) =>
    selectStartable(open, policy, release, takingNoPlace, places, atWork).length === 0 &&
    selectSessionsToEnd(open, policy, release, atWork, takingNoPlace).length === 0;
  let ofAnyStream = nextRelease(open, since);
  // why: a stream that goes on may wait for a runtime that refused only a paused one; held by "is the end of the hold of a paused stream while a stream of another project waits for that runtime"
  while (ofAnyStream !== undefined && letsNothingStart(ofAnyStream))
    ofAnyStream = nextRelease(open, ofAnyStream);
  return [nextRelease(goingOn, since), ofAnyStream].filter((release) => release !== undefined);
}

import {
  type Instant,
  nextRelease,
  type Policy,
  type StreamId,
  type StreamSnapshot,
  selectStartable,
} from "@boros/kernel";

type StreamsThatWait = {
  readonly open: readonly StreamSnapshot[];
  readonly goingOn: readonly StreamSnapshot[];
  readonly takingNoPlace: ReadonlySet<StreamId>;
};

export function listNextReleasesForWork(
  policy: Policy,
  { open, goingOn, takingNoPlace }: StreamsThatWait,
  since: Instant,
): Instant[] {
  const letsNothingStart = (release: Instant) =>
    selectStartable(open, policy, release, takingNoPlace).length === 0;
  let ofAnyStream = nextRelease(open, since);
  // why: a stream that goes on may wait for a runtime that refused only a paused one; held by "is the end of the hold of a paused stream while a stream of another project waits for that runtime"
  while (ofAnyStream !== undefined && letsNothingStart(ofAnyStream))
    ofAnyStream = nextRelease(open, ofAnyStream);
  return [nextRelease(goingOn, since), ofAnyStream].filter((release) => release !== undefined);
}

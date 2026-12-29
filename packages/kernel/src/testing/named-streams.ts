import * as fc from "fast-check";
import { MAX_AFTER_STREAMS, type ParkReason, ParkReasonSchema } from "../plan/plan.ts";
import type { NamedStream } from "../scheduling/after.ts";
import { revisitAt } from "../scheduling/revisit.ts";
import type { StreamSnapshot } from "../scheduling/schedule.ts";
import { StreamIdSchema } from "../shared/ids.ts";
import { ABSENT, type StreamState } from "../state/state.ts";
import { plan, policy, TEST_POLICY } from "./arbitraries.ts";
import { approved, ONE_STEP, planned, reviewing, told } from "./telling.ts";
import { apply, instantAt, lastState, walk } from "./walk.ts";

export const QUEUED = apply(ABSENT, { type: "OpenStream", intent: "a request" }, TEST_POLICY).after;
export const READY = planned();
const INTEGRATING = told(TEST_POLICY, reviewing(), approved).after;
export const MERGED = lastState(walk(ONE_STEP, TEST_POLICY, [0, 0, 0, 0, 0, 0, 0, 0], false));

const stateOfAnyWalk: fc.Arbitrary<StreamState> = fc
  .tuple(plan, policy, fc.array(fc.nat(), { maxLength: 30 }))
  .map(([steps, limits, picks]) => lastState(walk(steps, limits, picks, true)));

export function parkedFor(reason: ParkReason): StreamState {
  if (READY.status !== "ready") throw new Error(`a planned stream is ${READY.status}`);
  return { status: "parked", reason, detail: "as the test says", at: READY };
}

export const UNREADABLE: StreamState = { status: "inconsistent", event: undefined, previous: "ready" };

const parkedState = fc.constantFrom(...ParkReasonSchema.options).map(parkedFor);

function namedStreamIn(state: fc.Arbitrary<StreamState>): fc.Arbitrary<Omit<NamedStream, "id">> {
  return fc.tuple(state, policy, fc.nat({ max: 5 })).map(([reached, limits, revisits]) => ({
    state: reached,
    willBeTakenUpAgain:
      reached.status === "parked" &&
      revisitAt({ reason: reached.reason, at: instantAt(0), revisits }, limits) !== undefined,
  }));
}

function namedStreamsIn(state: fc.Arbitrary<StreamState>): fc.Arbitrary<NamedStream[]> {
  return fc
    .array(namedStreamIn(state), { minLength: 1, maxLength: MAX_AFTER_STREAMS })
    .map((all) => all.map((each, index) => ({ ...each, id: StreamIdSchema.parse(`named-${index}`) })));
}

const mergedState = fc.constant(MERGED);
const stateOnItsWay = fc.constantFrom(QUEUED, READY, INTEGRATING);
const anyState = fc.oneof(mergedState, stateOnItsWay, stateOfAnyWalk, parkedState, fc.constant(UNREADABLE));

export const mergedNamedStreams = namedStreamsIn(mergedState);
export const namedStreams = fc.oneof(
  mergedNamedStreams,
  namedStreamsIn(fc.oneof(mergedState, stateOnItsWay)),
  namedStreamsIn(anyState),
);

const waitingForStart = fc.constantFrom(QUEUED, READY);

function snapshotsOf(states: fc.Arbitrary<Omit<StreamSnapshot, "id">>): fc.Arbitrary<StreamSnapshot[]> {
  return fc
    .array(states, { maxLength: 12 })
    .map((all) => all.map((each, index) => ({ ...each, id: StreamIdSchema.parse(`stream-${index}`) })));
}

const naming = (after: fc.Arbitrary<NamedStream[]>) => fc.record({ state: waitingForStart, after });
const namingNone = fc.record({ state: fc.oneof(waitingForStart, stateOfAnyWalk) });

export const streamsOfWhichSomeNameOthers = snapshotsOf(fc.oneof(naming(namedStreams), namingNone));
export const streamsOfWhichSomeNameMergedOnes = snapshotsOf(fc.oneof(naming(mergedNamedStreams), namingNone));

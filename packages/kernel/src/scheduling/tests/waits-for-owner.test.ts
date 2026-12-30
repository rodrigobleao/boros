import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type ParkReason, ParkReasonSchema } from "../../plan/plan.ts";
import { ABSENT, type StreamState } from "../../state/state.ts";
import { plan, policy } from "../../testing/arbitraries.ts";
import { MERGED, parkedFor, QUEUED, READY, UNREADABLE } from "../../testing/named-streams.ts";
import { RULE } from "../../testing/naming-parts.ts";
import { commitNumber, instantAt, lastState, walk } from "../../testing/walk.ts";
import { revisitAt } from "../revisit.ts";
import {
  findCommitKeptForAuthorization,
  isWaitingForOwner,
  type RefusedVersionThatMayWait,
} from "../waits-for-owner.ts";

const TAKEN_UP_BY_ITSELF = [
  "effect_failed",
  "planning_failed",
  "review_failed",
  "runs_without_turn",
  "could_not_run",
  "vendor_refused_request",
] as const satisfies readonly ParkReason[];
const LEFT_TO_ITS_OWNER = [
  "attempts_exhausted",
  "out_of_reach",
  "blocked_outside",
  "conflict",
  "broken_after_rebase",
  "budget_exhausted",
  "ended_by_analyst",
  "review_not_converging",
  "needs_authorization",
] as const satisfies readonly ParkReason[];

const revisits = fc.nat({ max: 9 });
const states: fc.Arbitrary<StreamState> = fc
  .tuple(plan, policy, fc.array(fc.nat(), { maxLength: 30 }))
  .map(([steps, limits, picks]) => lastState(walk(steps, limits, picks, true)));
const named = fc.option(fc.oneof(states, fc.constantFrom(...ParkReasonSchema.options).map(parkedFor)), {
  nil: undefined,
});

const ALONE = { kind: "stream", willBeTakenUpAgain: false, isQueueOfProjectStopped: false } as const;

describe("a stream that is parked", () => {
  it("is of a reason that these tests know", () => {
    expect([...TAKEN_UP_BY_ITSELF, ...LEFT_TO_ITS_OWNER, "cancelled", "after_ended"].sort()).toEqual(
      [...ParkReasonSchema.options].sort(),
    );
  });

  it("waits for its owner once the policy has no revisit left, and not before nor while a stopped queue holds it", async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom(...TAKEN_UP_BY_ITSELF),
        policy,
        revisits,
        fc.boolean(),
        (reason, limits, times, isQueueOfProjectStopped) => {
          const due = revisitAt({ reason, at: instantAt(5), revisits: times }, limits);
          const isWaiting = isWaitingForOwner({
            kind: "stream",
            state: parkedFor(reason),
            willBeTakenUpAgain: due !== undefined,
            isQueueOfProjectStopped,
          });
          const isHeld = reason === "could_not_run" && isQueueOfProjectStopped;
          expect(isWaiting).toBe(times >= limits.revisit.times && !isHeld);
        },
      ),
    );
  });

  it("waits for its owner whatever the policy and the queue, when waiting does not change its reason", async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom(...LEFT_TO_ITS_OWNER),
        policy,
        revisits,
        fc.boolean(),
        named,
        (reason, limits, times, isQueueOfProjectStopped, cameAfter) => {
          const due = revisitAt({ reason, at: instantAt(5), revisits: times }, limits);
          const state = parkedFor(reason);
          const willBeTakenUpAgain = due !== undefined;
          expect(
            isWaitingForOwner({
              kind: "stream",
              state,
              willBeTakenUpAgain,
              isQueueOfProjectStopped,
              cameAfter,
            }),
          ).toBe(true);
        },
      ),
    );
  });

  it("never waits once it was cancelled", async () => {
    await fc.assert(
      fc.property(fc.boolean(), named, (isQueueOfProjectStopped, cameAfter) => {
        const state = parkedFor("cancelled");
        expect(isWaitingForOwner({ ...ALONE, state, isQueueOfProjectStopped, cameAfter })).toBe(false);
      }),
    );
  });

  it.each(["attempts_exhausted", "review_not_converging"] as const)(
    "waits when a part of boros stopped it as %s",
    (reason) => {
      const parked = parkedFor(reason);
      if (parked.status !== "parked") throw new Error("The stream of the test is not parked.");
      const state: StreamState = {
        ...parked,
        causeLiesIn: { kind: "boros", part: RULE },
        borosCommit: commitNumber(1),
      };
      expect(isWaitingForOwner({ ...ALONE, state })).toBe(true);
    },
  );

  it.each([
    { said: "was cancelled", cameAfter: parkedFor("cancelled"), waits: true },
    { said: "cannot be read", cameAfter: UNREADABLE, waits: true },
    { said: "has no event", cameAfter: ABSENT, waits: true },
    { said: "is not known", cameAfter: undefined, waits: true },
    { said: "needs an authorization", cameAfter: parkedFor("needs_authorization"), waits: false },
    { said: "spent its attempts", cameAfter: parkedFor("attempts_exhausted"), waits: false },
    { said: "is itself parked behind another", cameAfter: parkedFor("after_ended"), waits: false },
    { said: "is planned next", cameAfter: QUEUED, waits: false },
    { said: "is on its way", cameAfter: READY, waits: false },
    { said: "is in the trunk", cameAfter: MERGED, waits: false },
  ])("as after_ended, when the stream it names $said, waits: $waits", ({ cameAfter, waits }) => {
    expect(isWaitingForOwner({ ...ALONE, state: parkedFor("after_ended"), cameAfter })).toBe(waits);
  });
});

describe("a stream in any state that a stream reaches", () => {
  it("waits only while it is parked", async () => {
    await fc.assert(
      fc.property(states, named, (state, cameAfter) => {
        fc.pre(state.status !== "parked");
        expect(isWaitingForOwner({ ...ALONE, state, cameAfter })).toBe(false);
      }),
    );
  });

  it("keeps a commit to let in only while it is parked for an authorization", async () => {
    await fc.assert(
      fc.property(states, (state) => {
        const isParkedForIt =
          state.status === "parked" &&
          [state.reason, state.cancelledFrom].some((reason) => reason === "needs_authorization");
        expect(findCommitKeptForAuthorization(state) !== undefined).toBe(isParkedForIt);
      }),
    );
  });
});

describe("an issue", () => {
  it.each([
    { newestAnswer: "needs_decision", areIssuesOfProjectRead: true, waits: true },
    { newestAnswer: "needs_decision", areIssuesOfProjectRead: false, waits: false },
    { newestAnswer: "worth_doing", areIssuesOfProjectRead: true, waits: false },
  ])(
    "whose newest answer is $newestAnswer, with issues read: $areIssuesOfProjectRead, waits: $waits",
    ({ waits, ...issue }) => {
      expect(isWaitingForOwner({ kind: "issue", ...issue })).toBe(waits);
    },
  );
});

describe("a stop of the queue", () => {
  it.each([true, false])("that stands: %s, waits the same", (isStanding) => {
    expect(isWaitingForOwner({ kind: "queue_stop", isStanding })).toBe(isStanding);
  });
});

describe("a version of boros that was refused", () => {
  const [RAN, ANOTHER] = [commitNumber(1), commitNumber(2)];
  const refused: RefusedVersionThatMayWait = {
    kind: "refused_version",
    isTrunkOfProjectFollowed: true,
    isNewestRefusal: true,
    stage: "install",
    ranWhenRefused: RAN,
    startedSince: [],
  };

  it.each([
    { said: "and nothing started since", told: {}, waits: true },
    { said: "and the same commit started since", told: { startedSince: [RAN, RAN] }, waits: true },
    { said: "and an unknown commit started since", told: { startedSince: [undefined] }, waits: true },
    { said: "and another commit started since", told: { startedSince: [RAN, ANOTHER, RAN] }, waits: false },
    { said: "at its trial", told: { stage: "trial" }, waits: true },
    { said: "as its owner put the one before back", told: { stage: "putBack" }, waits: false },
    { said: "before another was refused", told: { isNewestRefusal: false }, waits: false },
    { said: "in a project not followed", told: { isTrunkOfProjectFollowed: false }, waits: false },
  ])("$said, waits: $waits", ({ told, waits }) => {
    expect(isWaitingForOwner({ ...refused, ...told })).toBe(waits);
  });
});

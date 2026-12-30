import { describe, expect, it } from "vitest";
import { decide } from "../../decide/decide.ts";
import { evolve } from "../../evolve/evolve.ts";
import { ParkReasonSchema } from "../../plan/plan.ts";
import { PolicySchema } from "../../policy/policy.ts";
import { StreamEventSchema } from "../../state/events.ts";
import type { StreamState } from "../../state/state.ts";
import { TEST_POLICY } from "../../testing/arbitraries.ts";
import { outsideTry, stoppedByTests } from "../../testing/outside-tries.ts";
import { verifyingFirstStep, WHY_STOPPED_OUTSIDE } from "../../testing/refused-work.ts";
import { addressed, cancel, planned, refusedByGate, told } from "../../testing/telling.ts";
import { apply } from "../../testing/walk.ts";

const policyOfTries = (times: number) => PolicySchema.parse({ ...TEST_POLICY, outsideTries: { times } });

const parkAs = (reason: string, cause: object = { outsideCause: { kind: "no_gate" } }) =>
  StreamEventSchema.parse({ type: "StreamParked", reason, detail: WHY_STOPPED_OUTSIDE, ...cause });

const queued = told(TEST_POLICY, { status: "absent" }, { type: "OpenStream", intent: "a request" }).after;

describe("a try is refused, and changes nothing", () => {
  const refuses = (state: StreamState, command: object = outsideTry, limits = TEST_POLICY) => {
    const isHeldForOwner = state.status === "parked" && state.reason === "needs_authorization";
    const reason = isHeldForOwner ? "needs_authorization" : "unexpected_command";
    expect(decide(state, addressed(state, command), limits)).toStrictEqual({
      ok: false,
      refusal: { reason, status: state.status },
    });
    expect(told(limits, state, command).after).toBe(state);
  };

  it.each(ParkReasonSchema.options.filter((reason) => reason !== "blocked_outside"))(
    "of a stream parked as %s, whatever its park says of a cause outside",
    (reason) => {
      refuses(evolve(verifyingFirstStep(), parkAs(reason)));
      refuses(evolve(verifyingFirstStep(), parkAs(reason, {})));
    },
  );

  it("of a stream that was cancelled on top of such a park", () => {
    refuses(told(TEST_POLICY, stoppedByTests(), cancel).after);
  });

  it("of a stream that an older log parked, with no cause said", () => {
    refuses(evolve(planned(), parkAs("blocked_outside", {})));
  });

  it("of a stream that has no plan, and so no count of its tries", () => {
    refuses(evolve(queued, parkAs("blocked_outside")));
  });

  it("of a stream that is not parked", () => {
    refuses(planned());
    refuses(verifyingFirstStep());
  });

  it("when the command also says that a new version runs", () => {
    refuses(stoppedByTests(), { ...outsideTry, newVersionRuns: true });
  });

  it("always, by a policy of no tries", () => {
    refuses(stoppedByTests(), outsideTry, policyOfTries(0));
  });
});

it.each([1, 2, 10])("a policy of %d tries gives as many, and no more", (times) => {
  const limits = policyOfTries(times);
  let state = stoppedByTests();
  for (let made = 1; made <= times; made += 1) {
    const turn = told(limits, state, outsideTry);
    expect(turn.events).toMatchObject([{ type: "StreamResumed", outsideTry: { number: made } }]);
    state = told(limits, turn.after, refusedByGate).after;
  }
  expect(state).toMatchObject({ status: "parked", reason: "blocked_outside" });
  expect(apply(state, outsideTry, limits).events).toEqual([]);
});

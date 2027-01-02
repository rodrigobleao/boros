import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { evolve } from "../evolve/evolve.ts";
import { assess, type Change, isAtLeast } from "../plan/risk.ts";
import { type Policy, PolicySchema } from "../policy/policy.ts";
import { type StreamEvent, StreamEventSchema } from "../state/events.ts";
import { isJoiningBeingRead, isOwedRoundAwaited } from "../state/evolution.ts";
import type { LetIn } from "../state/progress.ts";
import { ABSENT, type StreamState } from "../state/state.ts";
import { letInPolicy, plan, policy, TEST_POLICY } from "../testing/arbitraries.ts";
import {
  approved,
  authorize,
  cancel,
  changed,
  clashed,
  gaveUp,
  letIn,
  movedUnder,
  NAMED_CHANGES,
  ONE_STEP,
  passed,
  planned,
  plannedAs,
  ran,
  refusedForGood,
  rejected,
  resume,
  reviewing,
  SEALED,
  sealed,
  start,
  TWO_STEPS,
  told,
} from "../testing/telling.ts";
import { apply, CHANGES, commitNumber, lastState, type Turn, walk, walkFrom } from "../testing/walk.ts";

const { text: README, manifest: MANIFEST, secret: SECRET } = NAMED_CHANGES;
const REPAIRED = commitNumber(9);
const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });

/** What a stream holds of what was let in, also where a parked or stopping stream stopped. */
function heldBy(state: StreamState): LetIn | undefined {
  const at = state.status === "parked" || state.status === "stopping" ? state.at : state;
  return "letIn" in at ? at.letIn : undefined;
}

/** The change that was let in, repaired for a trunk that moved, until it reports what it changed. */
function repaired(limits: Policy, before: StreamState, clash: boolean, change: Change = README): Turn {
  const repair = [start, ran, passed, { ...sealed, commit: REPAIRED }, changed(change)];
  return told(limits, before, ...movedUnder(limits, clash), ...repair);
}

/** The events after which a stream holds nothing of what was let in: each makes its change another, or ends it. */
const LOSES: ReadonlySet<StreamEvent["type"]> = new Set([
  "ReviewRejected",
  "StreamParked",
  "StreamMerged",
  "StreamReplanned",
  "AnalystSaidGoOnAtLadderEnd",
]);

/** Whether a seal applied to this state sends the stream on to a next step, whose change is another. */
function sealsBeforeTheLastStep(state: StreamState): boolean {
  return state.status === "sealing" && state.step < state.plan.length - 1;
}

/** The commit that a stream holds as let in after this event, applied to this state. */
function heldAfter(held: string | undefined, event: StreamEvent, state: StreamState): string | undefined {
  if (event.type === "StreamAuthorized") return event.tier === undefined ? undefined : event.head;
  if (isJoiningBeingRead(state) && event.type === "ReviewRejected") return held;
  if (event.type === "StepSealed" && sealsBeforeTheLastStep(state)) return undefined;
  if (event.type === "GatesFailed" && (event.purpose === "entry" || isOwedRoundAwaited(state)))
    return undefined;
  return LOSES.has(event.type) ? undefined : held;
}

/** Whether the event sends a change on without a review. */
function isReadUnasked(event: StreamEvent): boolean {
  return event.type === "ChangeAssessed" && event.reviewer === undefined;
}

const takesUpRefusedRound = (event: StreamEvent) =>
  event.type === "StreamResumed" && event.outsideTry?.asksAgain === "gates";

function heldInRefusedRound(state: StreamState): string | undefined {
  const at = state.status === "parked" || state.status === "stopping" ? state.at : state;
  return "refusedRound" in at ? at.refusedRound?.letIn?.head : undefined;
}

/**
 * Each state of the turns holds what the events say was let in, and while it holds something no
 * change of the stream goes on without a review.
 */
function expectHeldAsTold(before: string | undefined, turns: readonly Turn[]): void {
  let held = before;
  let heldAtRefusal = turns[0] && heldInRefusedRound(turns[0].before);
  for (const turn of turns) {
    let state = turn.before;
    for (const event of turn.events) {
      if (held !== undefined) expect(isReadUnasked(event)).toBe(false);
      if (event.type === "GatesFailed") heldAtRefusal = held;
      held = takesUpRefusedRound(event) ? heldAtRefusal : heldAfter(held, event, state);
      state = evolve(state, event);
    }
    expect(heldBy(turn.after)?.head).toBe(held);
  }
}

describe("a stream whose change was let in", () => {
  it("holds the commit, its tier and its judges, as the authorization says them", async () => {
    await fc.assert(
      fc.property(letInPolicy, fc.constantFrom(MANIFEST, SECRET), (limits, change) => {
        const { tier, judges } = assess(change, limits.risk);
        fc.pre(!isAtLeast(limits.risk.autonomy, tier));
        const after = letIn(limits, change);
        expect(after).toMatchObject({ status: "integrating", letIn: { head: SEALED, tier, judges } });
      }),
    );
  });

  it("is read again after a repair for a trunk that moved, whatever its tier and whatever the policy reviews", async () => {
    await fc.assert(
      fc.property(letInPolicy, fc.constantFrom(...CHANGES), fc.boolean(), (limits, change, clash) => {
        const turn = repaired(limits, letIn(limits, SECRET), clash, change);
        expect(turn.events[0]).toMatchObject({ type: "ChangeAssessed", head: REPAIRED });
        expect(turn.events[0]).toHaveProperty("reviewer");
        expect(turn.after).toMatchObject({ status: "reviewing", letIn: { head: SEALED, tier: "T3" } });
      }),
    );
  });

  it("holds nothing when it was let in by a log written before boros kept what was let in", () => {
    const old = StreamEventSchema.parse({ type: "StreamAuthorized", head: SEALED });
    const waiting = told(TEST_POLICY, reviewing(TEST_POLICY, SECRET), approved).after;
    const after = evolve(waiting, old);
    expect(after).toMatchObject({ status: "integrating", head: SEALED, letIn: undefined });
    // Its repair is read only when its tier asks for it, as before.
    const turn = repaired(TEST_POLICY, after, true);
    expect(turn.events[0]).toMatchObject({ type: "ChangeAssessed", head: REPAIRED });
    expect(turn.events[0]).not.toHaveProperty("reviewer");
  });

  it("keeps what was let in through the retries, the gates that refuse the repair and the rescue", () => {
    const rescue = { runtime: "scripted", model: "the-rescue" };
    const limits = PolicySchema.parse({ ...TEST_POLICY, routes: { ...TEST_POLICY.routes, rescue } });
    const turn = told(limits, letIn(limits, SECRET), clashed, start, ran, ...refusedForGood);
    expect(turn.events).toContainEqual(expect.objectContaining({ type: "StepRetryGranted", rescue: true }));
    expect(turn.after).toMatchObject({ status: "ready", rescued: true, letIn: { head: SEALED } });
  });
});

/** A stream whose change, of this kind, waits for whoever answers for the work to let it in. */
function waitingFor(change: Change): StreamState {
  const ended = reviewing(TEST_POLICY, change);
  return ended.status === "reviewing" ? told(TEST_POLICY, ended, approved).after : ended;
}

describe("the authorization of a change", () => {
  it("says the tier of the commit, and its judges only when it touches some, and is read back from the log as it was written", () => {
    const judges = { checks: ["package.json"], tests: [] };
    const cases = [
      [SECRET, { type: "StreamAuthorized", head: SEALED, tier: "T3" }],
      [MANIFEST, { type: "StreamAuthorized", head: SEALED, tier: "T2", judges }],
    ] as const;
    const limits = PolicySchema.parse({ ...TEST_POLICY, risk: { autonomy: "T1" } });
    for (const [change, expected] of cases) {
      const ended = reviewing(limits, change);
      const waiting = told(limits, ended, approved).after;
      const { events } = apply(waiting, authorize, limits);
      expect(events).toStrictEqual([expected]);
      const [read] = events.map((event) => StreamEventSchema.parse(event));
      expect(read).toStrictEqual(expected);
      expect(read && evolve(waiting, read)).toMatchObject({ letIn: { head: SEALED, tier: expected.tier } });
    }
  });

  it("names the commit alone for a stream that holds no assessment of its change", () => {
    const waiting = waitingFor(SECRET);
    if (waiting.status !== "parked" || !("head" in waiting.at)) throw new Error(waiting.status);
    const unassessed = { ...waiting, at: { ...waiting.at, assessed: undefined } };
    expect(apply(unassessed, authorize, TEST_POLICY).events).toStrictEqual([
      { type: "StreamAuthorized", head: SEALED },
    ]);
  });
});

/** What the tests below give by hand to a stream where no decision gives it. */
const GIVEN: LetIn = { head: SEALED, tier: "T3", judges: undefined };

/** The state as it is, holding what was given when it has a progress of its own: never a parked one. */
function given(state: StreamState): StreamState {
  return "letIn" in state ? { ...state, letIn: GIVEN } : state;
}

const ONE_TRY = PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 1 });

/** A stream of two steps whose first step waits for its seal. */
const SEALING_THE_FIRST = told(TEST_POLICY, planned(TEST_POLICY, TWO_STEPS), start, ran, passed).after;

/** A stream of two steps whose second step nothing finished, waiting for a new plan of what is left. */
const REPLANNING = told(
  ONE_TRY,
  planned(ONE_TRY, TWO_STEPS),
  start,
  ran,
  passed,
  sealed,
  start,
  gaveUp,
).after;

describe("what a stream holds of what was let in", () => {
  it("is nothing that a stream parked before it had a plan was given: it keeps where it stopped as it was", () => {
    const queued = apply(ABSENT, { type: "OpenStream", intent: "a request" }, TEST_POLICY).after;
    const parked = apply(queued, cancel, TEST_POLICY).after;
    expect(parked.status === "parked" && parked.at).toStrictEqual(queued);
  });

  it("is lost by a review that finds problems in the repair: the change is then changed for another reason", () => {
    const turn = told(TEST_POLICY, repaired(TEST_POLICY, letIn(TEST_POLICY, SECRET), true).after, rejected);
    expect(turn.after).toMatchObject({ status: "ready", letIn: undefined });
    const next = told(TEST_POLICY, turn.after, start, ran, passed, sealed, changed(README));
    expect(next.events[0]).not.toHaveProperty("reviewer");
  });

  it("is lost when the stream parks, so that a stream taken up again carries no word forward", () => {
    const ready = told(TEST_POLICY, letIn(TEST_POLICY, SECRET), clashed).after;
    expect(heldBy(ready)).toMatchObject({ head: SEALED });
    const parked = apply(ready, cancel, TEST_POLICY).after;
    expect(parked).toMatchObject({ status: "parked", at: { status: "ready", letIn: undefined } });
    const taken = told(TEST_POLICY, parked, resume).after;
    expect(taken).toMatchObject({ status: "ready", letIn: undefined });
  });

  it("is held from an authorization that says it until a rejection, a park, a go on at the end of its ladder or the trunk, and again by a try of the round that was refused under it, in any walk", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        expectHeldAsTold(undefined, walk(steps, limits, picks, true));
      }),
    );
  });

  it("is held through whatever comes of the repair of a change that was let in, until a rejection, a park, a go on at the end of its ladder or the trunk, and again by a try of the round that was refused under it", async () => {
    await fc.assert(
      fc.property(letInPolicy, fc.boolean(), choices, (limits, clash, picks) => {
        const moved = told(limits, letIn(limits, SECRET), ...movedUnder(limits, clash)).after;
        expectHeldAsTold(heldBy(moved)?.head, walkFrom(moved, ONE_STEP, limits, picks, true));
      }),
    );
  });

  it("is lost when its change becomes another, at a next step or a new plan, wherever it is in its plan", async () => {
    await fc.assert(
      fc.property(plan, letInPolicy, choices, choices, (steps, limits, before, picks) => {
        const doors = [
          [told(limits, given(SEALING_THE_FIRST), sealed), "StepSealed"],
          [told(limits, given(REPLANNING), plannedAs(ONE_STEP)), "StreamReplanned"],
        ] as const;
        for (const [door, reset] of doors) {
          expect(door.events.map(({ type }) => type)).toContain(reset);
          expectHeldAsTold(SEALED, [door, ...walkFrom(door.after, TWO_STEPS, limits, picks, true)]);
        }
        const anywhere = given(lastState(walk(steps, limits, before, true)));
        expectHeldAsTold(heldBy(anywhere)?.head, walkFrom(anywhere, steps, limits, picks, true));
      }),
    );
  });
});

import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Plan } from "../../plan/plan.ts";
import { type Policy, PolicySchema } from "../../policy/policy.ts";
import { type StreamId, StreamIdSchema } from "../../shared/ids.ts";
import { type Instant, InstantSchema } from "../../shared/instant.ts";
import { holdWaitedOutBy } from "../../state/decision.ts";
import { ABSENT, isAtWork, type StreamState, wantsPlace } from "../../state/state.ts";
import { plan, policy, TEST_POLICY } from "../../testing/arbitraries.ts";
import { heldWorkThatWalksReach, policyThatClimbsAtOnceToANewPlan } from "../../testing/held-work.ts";
import {
  approved,
  ONE_STEP,
  passed,
  passedHere,
  planned,
  ran,
  reviewing,
  start,
  told,
} from "../../testing/telling.ts";
import { answers, apply, instantAt } from "../../testing/walk.ts";
import {
  holdsInForce,
  placesHeld,
  type StreamSnapshot,
  selectStartable,
  waitingForPlace,
} from "../schedule.ts";

const STATUSES_OF_THE_REPOSITORY_ALONE = new Set(["sealing", "integrating"]);

const waitsForAStart = (state: StreamState) => state.status === "ready" || state.status === "queued";

const waitsForChecks = (state: StreamState) =>
  state.status === "checking" ||
  ((state.status === "verifying" || state.status === "reverifying") && state.awaits === "checks");

type Walker = { readonly id: StreamId; state: StreamState; carried: boolean; started: boolean };

type Seen = { waitedForAPlace: number; aheadOfAStart: number; heldOutOfAPlace: number };

const waitsOutAHold = (state: StreamState, now: Instant) =>
  isAtWork(state) && (holdWaitedOutBy(state)?.until ?? now) > now;

function openWalker(steps: Plan, index: number, limits: Policy): Walker {
  const command =
    index % 2 === 0
      ? ({ type: "PlanStream", intent: "a request", plan: steps } as const)
      : ({ type: "OpenStream", intent: "a request" } as const);
  return {
    id: StreamIdSchema.parse(`stream-${index}`),
    state: apply(ABSENT, command, limits).after,
    carried: false,
    started: false,
  };
}

function answerWalker(walker: Walker, turn: number, choice: number, limits: Policy): void {
  const options = answers(walker.state, turn);
  const command = options[choice % options.length];
  if (command) walker.state = apply(walker.state, command, limits).after;
}

function expectNoPlaceWhileHeld(
  walkers: readonly Walker[],
  now: Instant,
  places: readonly StreamId[],
  seen: Seen,
) {
  const heldOut = walkers.filter((each) => waitsOutAHold(each.state, now));
  for (const each of heldOut) {
    expect(wantsPlace(each.state, now)).toBe(false);
    expect(places).not.toContain(each.id);
  }
  if (heldOut.length > 0) seen.heldOutOfAPlace += 1;
}

function checkedPlaces(walkers: readonly Walker[], limits: Policy, now: Instant, seen: Seen): StreamId[] {
  const snapshots = walkers.map(({ id, state }) => ({ id, state }));
  const underWay = new Set(walkers.filter((each) => each.carried).map((each) => each.id));
  const held = placesHeld(snapshots, limits, now, underWay);
  const atWorkHere = walkers.filter(
    (each) => each.carried && !STATUSES_OF_THE_REPOSITORY_ALONE.has(each.state.status),
  );
  expect(held.length).toBeLessThanOrEqual(limits.maxConcurrentStreams);
  expect(atWorkHere.length).toBeLessThanOrEqual(limits.maxConcurrentStreams);
  for (const each of atWorkHere) expect(held).toContain(each.id);
  const waiting = waitingForPlace(snapshots, limits, now, underWay);
  expectNoPlaceWhileHeld(walkers, now, [...held, ...waiting], seen);
  if (waiting.length > 0) seen.waitedForAPlace += 1;
  const neverStarted = walkers.some((each) => !each.started && waitsForAStart(each.state));
  if (waiting.length > 0 && neverStarted) seen.aheadOfAStart += 1;
  return waiting;
}

function startIfPicked(
  walker: Walker,
  walkers: readonly Walker[],
  limits: Policy,
  turn: number,
  waiting: readonly StreamId[],
) {
  const at = instantAt(turn);
  const snapshots: StreamSnapshot[] = walkers.map(({ id, state }) => ({ id, state }));
  if (!selectStartable(snapshots, limits, at).includes(walker.id)) return;
  expect(waiting).toEqual([]);
  walker.state = apply(walker.state, { type: "StartWork", held: holdsInForce(snapshots, at) }, limits).after;
  walker.started = true;
}

function walkTogether(plans: readonly Plan[], limits: Policy, picks: readonly number[], seen: Seen): void {
  const walkers = plans.map((steps, index) => openWalker(steps, index, limits));
  picks.forEach((pick, turn) => {
    const waiting = checkedPlaces(walkers, limits, instantAt(turn), seen);
    const walker = walkers[pick % walkers.length];
    if (!walker) return;
    if (waitsForAStart(walker.state)) {
      startIfPicked(walker, walkers, limits, turn, waiting);
    } else if (waitsForChecks(walker.state) || walker.carried) {
      answerWalker(walker, turn, Math.floor(pick / walkers.length), limits);
      walker.carried = false;
    } else if (wantsPlace(walker.state, instantAt(turn)) && !waiting.includes(walker.id)) {
      walker.carried = true;
    }
  });
}

const fewPlaces = fc
  .tuple(policy, fc.integer({ min: 1, max: 3 }))
  .map(([limits, places]) => ({ ...limits, maxConcurrentStreams: places }));

const WALKS_THAT_MEET_A_WAIT_FOR_A_PLACE = { numRuns: 450, seed: 1 };

describe("streams that work at once, and whose checks at the remote answer at any turn", () => {
  it("are never more at work on this machine than the policy has places, and one back from its checks starts before any that never started, and none that waits out a hold takes one", async () => {
    const seen: Seen = { waitedForAPlace: 0, aheadOfAStart: 0, heldOutOfAPlace: 0 };
    await fc.assert(
      fc.property(
        fc.array(plan, { minLength: 2, maxLength: 5 }),
        fewPlaces,
        fc.array(fc.nat(), { minLength: 50, maxLength: 200 }),
        (plans, limits, picks) => walkTogether(plans, limits, picks, seen),
      ),
      WALKS_THAT_MEET_A_WAIT_FOR_A_PLACE,
    );
    expect(seen.waitedForAPlace).toBeGreaterThan(0);
    expect(seen.aheadOfAStart).toBeGreaterThan(0);
    expect(seen.heldOutOfAPlace).toBeGreaterThan(0);
  });
});

const NOW = instantAt(0);
const LIMIT_OF_ONE = { ...TEST_POLICY, maxConcurrentStreams: 1 };
const [older, younger] = [StreamIdSchema.parse("older"), StreamIdSchema.parse("younger")];
const running = told(LIMIT_OF_ONE, planned(LIMIT_OF_ONE, ONE_STEP), start).after;
const waitingForChecks = told(LIMIT_OF_ONE, running, ran, passedHere).after;

describe("the places of the policy", () => {
  it("are kept by the streams whose work is under way, also before an older stream that wants one", () => {
    const snapshots = [
      { id: older, state: reviewing(LIMIT_OF_ONE) },
      { id: younger, state: running },
    ];
    expect(placesHeld(snapshots, LIMIT_OF_ONE, NOW, new Set([younger]))).toEqual([younger]);
    expect(waitingForPlace(snapshots, LIMIT_OF_ONE, NOW, new Set([younger]))).toEqual([older]);
    expect(placesHeld(snapshots, LIMIT_OF_ONE, NOW, new Set())).toEqual([older]);
  });

  it("are held once by each stream that wants one, when the policy has more places than streams", () => {
    const snapshots = [
      { id: older, state: reviewing(LIMIT_OF_ONE) },
      { id: younger, state: running },
    ];
    const roomy = { ...TEST_POLICY, maxConcurrentStreams: 3 };

    expect(placesHeld(snapshots, roomy, NOW, new Set([younger]))).toEqual([younger, older]);
  });

  it("go first to the oldest when a seal is all that is under way, which keeps no place", () => {
    const sealing = told(LIMIT_OF_ONE, waitingForChecks, passed).after;
    expect(sealing.status).toBe("sealing");
    const snapshots = [
      { id: older, state: reviewing(LIMIT_OF_ONE) },
      { id: younger, state: sealing },
    ];
    expect(placesHeld(snapshots, LIMIT_OF_ONE, NOW, new Set([younger]))).toEqual([older]);
  });

  it("hold back no seal and no move of the trunk of a stream that holds none", () => {
    const sealing = told(LIMIT_OF_ONE, waitingForChecks, passed).after;
    const integrating = told(LIMIT_OF_ONE, reviewing(LIMIT_OF_ONE), approved).after;
    expect(integrating.status).toBe("integrating");
    for (const state of [sealing, integrating]) {
      const snapshots = [
        { id: older, state: running },
        { id: younger, state },
      ];
      expect(placesHeld(snapshots, LIMIT_OF_ONE, NOW, new Set([older]))).toEqual([older]);
      expect(waitingForPlace(snapshots, LIMIT_OF_ONE, NOW, new Set([older]))).toEqual([]);
    }
  });
});

const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });

const MOST_PLACES_OF_A_POLICY = 16;

const ROUTE_OF_A_RUNTIME_NO_WALK_HOLDS = { runtime: "elsewhere" };

const WALKS_THAT_REACH_A_HELD_NEW_PLAN = { numRuns: 1_500, seed: 1 };

describe("every place of a policy taken by diagnoses, new plans and reviews that wait out a hold", () => {
  it("leaves a stream on a route that no hold covers to start while every hold is in force, and not once every hold ended", async () => {
    const waiting = StreamIdSchema.parse("waiting");
    const seen = new Set<string>();
    await fc.assert(
      fc.property(plan, policyThatClimbsAtOnceToANewPlan, choices, (steps, limits, picks) => {
        const held = heldWorkThatWalksReach(steps, limits, picks).slice(0, MOST_PLACES_OF_A_POLICY);
        if (held.length === 0) return;
        const places = PolicySchema.parse({
          ...limits,
          maxConcurrentStreams: held.length,
          routes: { ...limits.routes, implement: ROUTE_OF_A_RUNTIME_NO_WALK_HOLDS },
        });
        const planned = apply(ABSENT, { type: "PlanStream", intent: "a request", plan: steps }, places).after;
        const snapshots = [
          ...held.map(({ state }, index) => ({ id: StreamIdSchema.parse(`held-${index}`), state })),
          { id: waiting, state: planned },
        ];
        const ends = held.map(({ holdEndsAt }) => holdEndsAt);
        const whileEveryHoldIsInForce = InstantSchema.parse(Math.min(...ends) - 1);
        const onceEveryHoldEnded = InstantSchema.parse(Math.max(...ends));
        expect(selectStartable(snapshots, places, whileEveryHoldIsInForce)).toEqual([waiting]);
        expect(selectStartable(snapshots, places, onceEveryHoldEnded)).toEqual([]);
        for (const { state } of held) seen.add(state.status);
      }),
      WALKS_THAT_REACH_A_HELD_NEW_PLAN,
    );
    expect([...seen].sort()).toEqual(["analyzing", "diagnosing", "replanning", "reviewing"]);
  });
});

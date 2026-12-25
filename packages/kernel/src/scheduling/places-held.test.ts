import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Policy } from "../policy/policy.ts";
import { type StreamId, StreamIdSchema } from "../shared/ids.ts";
import type { Instant } from "../shared/instant.ts";
import { machineReading, plan, policy, TEST_POLICY, withHighestPlaces } from "../testing/arbitraries.ts";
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
} from "../testing/telling.ts";
import { answers, apply, instantAt } from "../testing/walk.ts";
import type { Plan } from "../work/plan.ts";
import { ABSENT, holdWaitedOutBy, isAtWork, type StreamState, wantsPlace } from "../work/state.ts";
import { type MachineReading, placesOpenFor } from "./places-open.ts";
import {
  holdsInForce,
  placesHeld,
  type StreamSnapshot,
  selectStartable,
  waitingForPlace,
} from "./schedule.ts";

const STATUSES_OF_THE_REPOSITORY_ALONE = new Set(["sealing", "integrating"]);

const waitsForAStart = (state: StreamState) => state.status === "ready" || state.status === "queued";

const waitsForChecks = (state: StreamState) =>
  (state.status === "verifying" || state.status === "reverifying") && state.awaits === "checks";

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

type StreamsOfTurn = Readonly<Record<"atWork" | "wanting" | "held" | "waiting", readonly StreamId[]>>;

type PlacesOfTurn = StreamsOfTurn & { readonly open: number };

type Turn = { readonly pick: number; readonly reading: MachineReading };

type WatchTurn = (reading: MachineReading, places: PlacesOfTurn, gavePlace: boolean, limits: Policy) => void;

const worksHere = (walker: Walker) =>
  walker.carried && !STATUSES_OF_THE_REPOSITORY_ALONE.has(walker.state.status);

function checkedPlaces(
  walkers: readonly Walker[],
  limits: Policy,
  now: Instant,
  reading: MachineReading,
  seen: Seen,
): PlacesOfTurn {
  const snapshots = walkers.map(({ id, state }) => ({ id, state }));
  const underWay = new Set(walkers.filter((each) => each.carried).map((each) => each.id));
  const atWork = walkers.filter(worksHere).map((each) => each.id);
  const { open } = placesOpenFor(reading, limits, atWork.length);
  const held = placesHeld(snapshots, open, now, underWay);
  expect(held.length).toBeLessThanOrEqual(limits.maxConcurrentStreams);
  expect(atWork.length).toBeLessThanOrEqual(limits.maxConcurrentStreams);
  for (const id of atWork) expect(held).toContain(id);
  const waiting = waitingForPlace(snapshots, open, now, underWay);
  expectNoPlaceWhileHeld(walkers, now, [...held, ...waiting], seen);
  if (waiting.length > 0) seen.waitedForAPlace += 1;
  const neverStarted = walkers.some((each) => !each.started && waitsForAStart(each.state));
  if (waiting.length > 0 && neverStarted) seen.aheadOfAStart += 1;
  const wanting = walkers.filter((each) => wantsPlace(each.state, now)).map((each) => each.id);
  return { open, atWork, wanting, held, waiting };
}

function startIfPicked(
  walker: Walker,
  walkers: readonly Walker[],
  limits: Policy,
  turn: number,
  { open, waiting }: PlacesOfTurn,
): boolean {
  const at = instantAt(turn);
  const snapshots: StreamSnapshot[] = walkers.map(({ id, state }) => ({ id, state }));
  if (!selectStartable(snapshots, limits, open, at).includes(walker.id)) return false;
  expect(waiting).toEqual([]);
  walker.state = apply(walker.state, { type: "StartWork", held: holdsInForce(snapshots, at) }, limits).after;
  walker.started = true;
  return true;
}

function moveWalker(
  walker: Walker,
  walkers: readonly Walker[],
  limits: Policy,
  { turn, choice }: { readonly turn: number; readonly choice: number },
  places: PlacesOfTurn,
): boolean {
  if (waitsForAStart(walker.state)) return startIfPicked(walker, walkers, limits, turn, places);
  if (waitsForChecks(walker.state) || walker.carried) {
    answerWalker(walker, turn, choice, limits);
    walker.carried = false;
    return false;
  }
  if (!wantsPlace(walker.state, instantAt(turn)) || places.waiting.includes(walker.id)) return false;
  walker.carried = true;
  return worksHere(walker);
}

function walkTogether(
  plans: readonly Plan[],
  limits: Policy,
  turns: readonly Turn[],
  seen: Seen,
  watchTurn: WatchTurn = () => {},
): void {
  const walkers = plans.map((steps, index) => openWalker(steps, index, limits));
  turns.forEach(({ pick, reading }, turn) => {
    const places = checkedPlaces(walkers, limits, instantAt(turn), reading, seen);
    const walker = walkers[pick % walkers.length];
    if (!walker) return;
    const choice = Math.floor(pick / walkers.length);
    const gavePlace = moveWalker(walker, walkers, limits, { turn, choice }, places);
    watchTurn(reading, places, gavePlace, limits);
  });
}

const fewPlaces = fc
  .tuple(policy, fc.integer({ min: 1, max: 3 }), fc.integer({ min: 1, max: 3 }))
  .map(([limits, lowest, highest]) =>
    withHighestPlaces({ ...limits, places: { ...limits.places, lowest } }, highest),
  );

const severalPlans = fc.array(plan, { minLength: 2, maxLength: 5 });

const turnWithReading = fc.record({ pick: fc.nat(), reading: machineReading });
const manyTurns = fc.array(turnWithReading, { minLength: 50, maxLength: 200 });

const WALKS_THAT_MEET_A_WAIT_FOR_A_PLACE = 300;

async function walkManyTogether(watchTurn?: WatchTurn): Promise<Seen> {
  const seen: Seen = { waitedForAPlace: 0, aheadOfAStart: 0, heldOutOfAPlace: 0 };
  await fc.assert(
    fc.property(severalPlans, fewPlaces, manyTurns, (plans, limits, turns) =>
      walkTogether(plans, limits, turns, seen, watchTurn),
    ),
    { numRuns: WALKS_THAT_MEET_A_WAIT_FOR_A_PLACE },
  );
  return seen;
}

describe("streams that work at once, and whose checks at the remote answer at any turn", () => {
  it("are never more at work on this machine than the policy has places, and one back from its checks starts before any that never started, and none that waits out a hold takes one", async () => {
    const seen = await walkManyTogether();
    expect(seen.waitedForAPlace).toBeGreaterThan(0);
    expect(seen.aheadOfAStart).toBeGreaterThan(0);
    expect(seen.heldOutOfAPlace).toBeGreaterThan(0);
  });
});

const metBetweenTheNumbers = {
  waitedWithTheLowestHeld: 0,
  fewerWantedThanTheLowest: 0,
  allTheHighestHeld: 0,
};

function expectPlacesBetweenLowestAndHighest({ held, wanting, waiting }: PlacesOfTurn, limits: Policy) {
  const { maxConcurrentStreams: highest, places } = limits;
  expect(held.length).toBeLessThanOrEqual(highest);
  if (held.length < places.lowest) {
    expect(waiting).toEqual([]);
    expect([...held].sort()).toEqual([...wanting].sort());
    if (wanting.length > 0) metBetweenTheNumbers.fewerWantedThanTheLowest += 1;
  } else if (held.length === highest && highest > places.lowest) {
    metBetweenTheNumbers.allTheHighestHeld += 1;
  } else if (waiting.length > 0) {
    metBetweenTheNumbers.waitedWithTheLowestHeld += Number(held.length === places.lowest);
  }
}

const metOverALimit = { refusedANewPlace: 0, keptAboveTheLowest: 0, givenUnderTheLowest: 0 };

function expectNoNewPlaceAboveLowest(
  { atWork, held, waiting }: PlacesOfTurn,
  gavePlace: boolean,
  lowest: number,
) {
  if (atWork.length < lowest) {
    expect(held.length).toBeLessThanOrEqual(lowest);
    metOverALimit.givenUnderTheLowest += Number(gavePlace);
    return;
  }
  expect(gavePlace).toBe(false);
  expect(held.filter((id) => !atWork.includes(id))).toEqual([]);
  metOverALimit.refusedANewPlace += Number(waiting.length > 0);
  metOverALimit.keptAboveTheLowest += Number(atWork.length > lowest);
}

describe("the places held while the reading of the machine changes from turn to turn", () => {
  it("are never above the highest number, nor under the lowest while a stream waits for one, unless every stream that wants one holds one", async () => {
    await walkManyTogether((_reading, places, _gavePlace, limits) =>
      expectPlacesBetweenLowestAndHighest(places, limits),
    );
    for (const times of Object.values(metBetweenTheNumbers)) expect(times).toBeGreaterThan(0);
  });

  it("go to no stream that held none on a turn over a limit or unread, unless fewer than the lowest were held, and stay with the work under way", async () => {
    await walkManyTogether((reading, places, gavePlace, limits) => {
      if (reading.kind === "unwatched" || reading.kind === "under") return;
      expectNoNewPlaceAboveLowest(places, gavePlace, limits.places.lowest);
    });
    for (const times of Object.values(metOverALimit)) expect(times).toBeGreaterThan(0);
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
    expect(placesHeld(snapshots, 1, NOW, new Set([younger]))).toEqual([younger]);
    expect(waitingForPlace(snapshots, 1, NOW, new Set([younger]))).toEqual([older]);
    expect(placesHeld(snapshots, 1, NOW, new Set())).toEqual([older]);
  });

  it("are held once by each stream that wants one, when the policy has more places than streams", () => {
    const snapshots = [
      { id: older, state: reviewing(LIMIT_OF_ONE) },
      { id: younger, state: running },
    ];
    expect(placesHeld(snapshots, 3, NOW, new Set([younger]))).toEqual([younger, older]);
  });

  it("go first to the oldest when a seal is all that is under way, which keeps no place", () => {
    const sealing = told(LIMIT_OF_ONE, waitingForChecks, passed).after;
    expect(sealing.status).toBe("sealing");
    const snapshots = [
      { id: older, state: reviewing(LIMIT_OF_ONE) },
      { id: younger, state: sealing },
    ];
    expect(placesHeld(snapshots, 1, NOW, new Set([younger]))).toEqual([older]);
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
      expect(placesHeld(snapshots, 1, NOW, new Set([older]))).toEqual([older]);
      expect(waitingForPlace(snapshots, 1, NOW, new Set([older]))).toEqual([]);
    }
  });
});

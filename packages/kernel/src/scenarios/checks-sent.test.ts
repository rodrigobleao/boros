import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { decide } from "../decide/decide.ts";
import { type Effect, effectsOf } from "../effects/effects.ts";
import { evolve } from "../evolve/evolve.ts";
import { ParkReasonSchema, type PurposeReachingRemote } from "../plan/plan.ts";
import { EffectIdSchema } from "../shared/ids.ts";
import { StreamCommandSchema } from "../state/commands.ts";
import type { StreamEvent } from "../state/events.ts";
import { ABSENT, type StreamState, type StreamStatus } from "../state/state.ts";
import { plan, policyWithLadderSoonAtItsEnd, TEST_POLICY } from "../testing/arbitraries.ts";
import { awaitingBothRounds, numberOf, reverifyingOnTop, toldBy } from "../testing/both-rounds.ts";
import { parkedFor, UNREADABLE } from "../testing/named-streams.ts";
import {
  cancel,
  checkingWholeChange,
  effectsOfTurn,
  gatesNext,
  ONE_STEP,
  passed,
  passedHere,
  planned,
  ran,
  refusedByGate,
  resume,
  start,
  told,
} from "../testing/telling.ts";
import { apply, askOf, commitNumber, walk, walkFrom } from "../testing/walk.ts";

const PURPOSES = ["step", "change", "integration"] as const;
const round = EffectIdSchema.parse("effect-7");
const sent = { commit: commitNumber(9), round };
const stuck = { ...sent, stuckJobs: ["verify", "mutation (3)"], jobsWaiting: 5, jobsRunning: 0 };
const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });
const SAME_WALKS_EVERY_TIME = { numRuns: 1_000, seed: 1 };

const commandsFor = (purpose: PurposeReachingRemote, ask: number) =>
  [
    { type: "RecordChecksSent", ask, purpose, ...sent },
    { type: "RecordChecksToldStuck", ask, purpose, ...stuck },
    { type: "RecordStuckChecksWentOn", ask, purpose, round },
  ] as const;
const eventsFor = (purpose: PurposeReachingRemote) =>
  [
    { type: "ChecksSent", purpose, ...sent },
    { type: "ChecksToldStuck", purpose, ...stuck },
    { type: "StuckChecksWentOn", purpose, round },
  ] as const;

const judgingStep = told(TEST_POLICY, planned(TEST_POLICY, ONE_STEP), start, ran).after;
const judgingOnTop = reverifyingOnTop();
const bothRounds = awaitingBothRounds();

const WAITING: readonly { what: string; purpose: PurposeReachingRemote; state: StreamState }[] = [
  { what: "a step", purpose: "step", state: told(TEST_POLICY, judgingStep, passedHere).after },
  { what: "the whole change", purpose: "change", state: checkingWholeChange() },
  {
    what: "a change on top of the trunk",
    purpose: "integration",
    state: told(TEST_POLICY, judgingOnTop, passedHere).after,
  },
  { what: "a change whose unheld gates go on beside them", purpose: "integration", state: bothRounds },
  {
    what: "a change whose unheld gates passed before them",
    purpose: "integration",
    state: toldBy("unheld gates", TEST_POLICY, bothRounds, passed).after,
  },
];

const purposeAwaitedIn = (state: StreamState): PurposeReachingRemote | undefined => {
  switch (state.status) {
    case "checking":
      return "change";
    case "verifying":
      return state.awaits === "checks" ? "step" : undefined;
    case "reverifying":
      return state.awaits === "checks" ? "integration" : undefined;
    default:
      return undefined;
  }
};

function expectRefusedAsStale(state: StreamState, purpose: PurposeReachingRemote, ask: number): void {
  const refused = { ok: false, refusal: { reason: "stale_report", status: state.status } };
  for (const command of commandsFor(purpose, ask))
    expect(decide(state, command, TEST_POLICY)).toEqual(refused);
}

describe.each(WAITING)("a stream that waits for the checks at the remote of $what", ({ purpose, state }) => {
  it("says that they were sent, told stuck and went on, each in one event that changes nothing and calls for nothing", () => {
    const turns = commandsFor(purpose, askOf(state)).map((command) => apply(state, command, TEST_POLICY));
    expect(turns.map(({ events }) => events)).toStrictEqual(eventsFor(purpose).map((event) => [event]));
    for (const turn of turns) {
      expect(turn.after).toStrictEqual(state);
      expect(effectsOfTurn(turn)).toEqual([]);
    }
  });

  it("refuses each for another purpose, and its log cannot follow with one", () => {
    for (const other of PURPOSES.filter((each) => each !== purpose)) {
      expectRefusedAsStale(state, other, askOf(state));
      for (const event of eventsFor(other)) {
        const stopped = { status: "inconsistent", event: event.type, previous: state.status };
        expect(evolve(state, event)).toEqual(stopped);
      }
    }
  });

  it("refuses each for the ask before and for the next one", () => {
    for (const ask of [askOf(state) - 1, askOf(state) + 1]) expectRefusedAsStale(state, purpose, ask);
  });

  it("takes the answer of the round under the number that it had before", () => {
    const report = StreamCommandSchema.parse({ ...passed, ask: askOf(state) });
    const without = apply(state, report, TEST_POLICY);
    const turn = apply(eventsFor(purpose).reduce(evolve, state), report, TEST_POLICY);
    expect(turn.events).toMatchObject([{ type: "GatesPassed", purpose }]);
    expect(turn).toStrictEqual(without);
  });

  it("refuses each once it was cancelled, and once it was taken up again under another number", () => {
    const stopped = told(TEST_POLICY, state, cancel).after;
    const takenUp = told(TEST_POLICY, stopped, resume).after;
    expect([stopped.status, takenUp.status]).toEqual(["parked", state.status]);
    for (const later of [stopped, takenUp]) expectRefusedAsStale(later, purpose, askOf(state));
    for (const command of commandsFor(purpose, askOf(takenUp)))
      expect(decide(takenUp, command, TEST_POLICY).ok).toBe(true);
  });
});

const stateOfEachStatus = new Map<StreamStatus, StreamState>([
  [ABSENT.status, ABSENT],
  [UNREADABLE.status, UNREADABLE],
]);
for (const [steps, limits, picks] of await fc.sample(
  fc.tuple(plan, policyWithLadderSoonAtItsEnd, choices),
  SAME_WALKS_EVERY_TIME,
)) {
  for (const { after } of walk(steps, limits, picks, true)) {
    if (purposeAwaitedIn(after) === undefined) stateOfEachStatus.set(after.status, after);
  }
}
stateOfEachStatus.set("verifying", judgingStep);
stateOfEachStatus.set("reverifying", judgingOnTop);

const MAY_WAIT_FOR_NO_CHECKS_WHILE = {
  absent: true,
  queued: true,
  planning: true,
  ready: true,
  running: true,
  verifying: true,
  diagnosing: true,
  replanning: true,
  analyzing: true,
  sealing: true,
  checking: false,
  assessing: true,
  reviewing: true,
  integrating: true,
  reverifying: true,
  proving: true,
  stopping: true,
  merged: true,
  parked: true,
  divided: true,
  inconsistent: true,
} as const satisfies Record<StreamStatus, boolean>;

describe("a stream that waits for no checks at the remote", () => {
  const refusing = Object.entries(MAY_WAIT_FOR_NO_CHECKS_WHILE).flatMap(([status, mayWaitForNone]) =>
    mayWaitForNone ? [status] : [],
  );

  function stateIn(status: string): StreamState {
    const state = [...stateOfEachStatus.values()].find((each) => each.status === status);
    if (state === undefined) throw new Error(`No walk reached a stream that is ${status}.`);
    return state;
  }

  it.each(refusing)(
    "refuses that they were sent, told stuck or went on while it is %s, for every purpose",
    (status) => {
      const state = stateIn(status);
      for (const purpose of PURPOSES) {
        expectRefusedAsStale(state, purpose, askOf(state));
        for (const event of eventsFor(purpose))
          expect(evolve(state, event)).toMatchObject({ status: "inconsistent", event: event.type });
      }
    },
  );

  it.each(ParkReasonSchema.options)("refuses each once it is parked for %s", (reason) => {
    for (const purpose of PURPOSES) expectRefusedAsStale(parkedFor(reason), purpose, 0);
  });

  it("refuses each again once a refusal had the gates of this machine start over", () => {
    const waiting = told(TEST_POLICY, judgingStep, passedHere).after;
    const again = told(TEST_POLICY, waiting, refusedByGate).after;
    expect(again).toMatchObject({ status: "verifying", awaits: "gates" });
    for (const ask of [askOf(waiting), askOf(again)]) expectRefusedAsStale(again, "step", ask);
  });

  it("refuses each under the number of the unheld gates, beside the checks and once they are left alone", () => {
    const unheld = numberOf("unheld gates", bothRounds);
    const alone = toldBy("checks", TEST_POLICY, bothRounds, passed).after;
    expect(alone).toMatchObject({ status: "proving", ask: unheld });
    for (const state of [bothRounds, alone]) {
      for (const purpose of PURPOSES) expectRefusedAsStale(state, purpose, unheld);
    }
  });

  it("refuses each while it waits for the last gates before the trunk", () => {
    const proving = told(TEST_POLICY, judgingOnTop, passedHere, passed, gatesNext).after;
    expect(proving.status).toBe("proving");
    for (const purpose of PURPOSES) expectRefusedAsStale(proving, purpose, askOf(proving));
  });
});

type Moment = {
  readonly event: StreamEvent;
  readonly state: StreamState;
  readonly effects: readonly Effect[];
};

function momentsOf(from: StreamState, events: readonly StreamEvent[]): Moment[] {
  let state = from;
  return events.map((event) => {
    state = evolve(state, event);
    return { event, state, effects: effectsOf(state, event) };
  });
}

function tellOfChecksWhereTaken(from: StreamState, events: readonly StreamEvent[]): StreamEvent[] {
  let state = from;
  const toldIn = (reached: StreamState): readonly StreamEvent[] => {
    const purpose = purposeAwaitedIn(reached);
    if (purpose === undefined) return [];
    return commandsFor(purpose, askOf(reached)).flatMap(
      (command) => apply(reached, command, TEST_POLICY).events,
    );
  };
  return [
    ...toldIn(state),
    ...events.flatMap((event) => {
      state = evolve(state, event);
      return [event, ...toldIn(state)];
    }),
  ];
}

const TOLD_OF_CHECKS: ReadonlySet<string> = new Set(eventsFor("step").map(({ type }) => type));
const isToldOfChecks = ({ type }: StreamEvent) => TOLD_OF_CHECKS.has(type);

function expectSameLifeWithChecksTold(from: StreamState, events: readonly StreamEvent[]): number {
  const without = events.filter((event) => !isToldOfChecks(event));
  const moments = momentsOf(from, tellOfChecksWhereTaken(from, without));
  expect(moments.filter(({ event }) => !isToldOfChecks(event))).toStrictEqual(momentsOf(from, without));
  const ofChecks = moments.filter(({ event }) => isToldOfChecks(event));
  expect(ofChecks.flatMap(({ effects }) => effects)).toEqual([]);
  return ofChecks.length;
}

describe("a life in which each round of checks at the remote is said to be sent, told stuck and gone on", () => {
  it.each([
    { from: "its request on", first: ABSENT },
    { from: "its two rounds before the trunk on", first: bothRounds },
  ])("has the states and the effects of the same life without it, from $from", async ({ first }) => {
    let told = 0;
    await fc.assert(
      fc.property(plan, policyWithLadderSoonAtItsEnd, choices, (steps, limits, picks) => {
        const turns =
          first === ABSENT ? walk(steps, limits, picks, true) : walkFrom(first, steps, limits, picks, true);
        const events = turns.flatMap((turn) => turn.events);
        told += expectSameLifeWithChecksTold(first, events);
      }),
    );
    expect(told).toBeGreaterThan(0);
  });
});

import {
  ABSENT,
  CommitIdSchema,
  evolve,
  InstantSchema,
  MS_PER_MINUTE,
  NO_USAGE,
  type StreamEvent,
  StreamEventSchema,
  StreamIdSchema,
} from "@boros/kernel";
import { plan as anyPlan, policy as anyPolicy, walk } from "@boros/kernel/testing";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { measureRunTimes } from "../../agent/run-times.ts";
import { gateRefusalBehindPark } from "../../gates/gate-refusal-behind-park.ts";
import { readWholeChangeRefusedOnceSealed } from "../../gates/refused-whole.ts";
import { isFirstWaitForBranchCommit, lastCommitOfBranch } from "../../gates/sealed-commit.ts";
import { evidenceOf } from "../../improve/evidence.ts";
import { recordTextOf } from "../../merge/change-text.ts";
import type { StoredEvent } from "../../ports.ts";
import { listRoundsOfWork } from "../../recovery/rounds.ts";
import { reportOf } from "../../reports/report.ts";
import { summaryOf } from "../../reports/summary.ts";
import { streamOf } from "../../service/front.ts";
import { TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { leaveOutRoundsOfReport } from "../../testing/remote-rounds-told.ts";
import { historyOfBodies, planned, stored } from "../../testing/stored.ts";
import * as readings from "../history.ts";
import { streamsNamedUntilFirstStart } from "../named-streams.ts";
import { refusalsNotRepeated } from "../refused-change.ts";
import { madeBy } from "../who-ran.ts";

const BOOKS = StreamIdSchema.parse("books");
const SEALED = CommitIdSchema.parse("a".repeat(40));
const START = InstantSchema.parse(0);
const LATER = InstantSchema.parse(MS_PER_MINUTE * 100_000);

const processesEnded = { type: "ProcessesEnded", work: "gates", effect: "effect-7", count: 2 };
const startLost = {
  type: "WorkStartLost",
  work: "run",
  effect: "effect-3",
  ending: { kind: "signal", signal: "SIGKILL" },
  lastAliveAt: 1_000,
  ranForMs: 500,
  outputEnd: "It was cut short.",
};
const BESIDE_WORK: ReadonlySet<string> = new Set([processesEnded.type, startLost.type]);
const resumed = { type: "StreamResumed" };
const started = { type: "RunStarted", step: 0, attempt: 1, route: { runtime: "fake" } };
const sealed = { type: "StepSealed", step: 0, commit: SEALED };
const awaited = { type: "ChecksAwaited", purpose: "change" };
const checksSentFor = (purpose: string) =>
  StreamEventSchema.parse({ type: "ChecksSent", purpose, commit: "5e".repeat(20), round: "effect-9" });
const checksSent = checksSentFor("change");
const oneJobWaits = { stuckJobs: ["verify"], jobsWaiting: 1, jobsRunning: 0 };
const tellingsOfChecksFor = (purpose: string): StreamEvent[] => [
  checksSentFor(purpose),
  StreamEventSchema.parse({ ...checksSentFor(purpose), type: "ChecksToldStuck", ...oneJobWaits }),
  StreamEventSchema.parse({ type: "StuckChecksWentOn", purpose, round: "effect-9" }),
];
const [, toldStuck, wentOn] = tellingsOfChecksFor("change");
const TOLD_OF_CHECKS: ReadonlySet<string> = new Set(tellingsOfChecksFor("change").map(({ type }) => type));
const upToTheTrunk = [
  started,
  { type: "RunSucceeded", step: 0, attempt: 1, usage: NO_USAGE, summary: "Done." },
  { type: "GatesPassed", purpose: "step" },
  sealed,
  { type: "ChangeAssessed", head: SEALED, tier: "T0", because: "Text.", files: 1, lines: 1 },
  { type: "StreamMerged", commit: SEALED },
];

const minuteByMinute = (...bodies: unknown[]) =>
  historyOfBodies(
    BOOKS,
    bodies.map((body, index): [number, unknown] => [(index + 1) * MS_PER_MINUTE, body]),
  );

type Reading = (history: readonly StoredEvent[]) => unknown;

const said = { type: "UrgencySaid" };
const takenBack = { type: "UrgencyTakenBack" };
const isOfMend = ({ type }: { readonly type: string }) => type === "ShortMendOpened" || type === "MendWent";
const isOfUrgency = ({ type }: { readonly type: string }) => type.startsWith("Urgency");

function leaveOutUrgencyOfState(history: readonly StoredEvent[]): unknown {
  return { ...readings.stateOf(history), urgent: undefined };
}

function leaveOutMendOfState(history: readonly StoredEvent[]): unknown {
  return { ...readings.stateOf(history), openMend: undefined };
}

function tellOfChecksWhereTaken(bodies: readonly StreamEvent[]): StreamEvent[] {
  let state = ABSENT;
  return bodies.flatMap((body) => {
    state = evolve(state, body);
    const told = ["step", "change", "integration"]
      .flatMap(tellingsOfChecksFor)
      .filter((event) => evolve(state, event).status !== "inconsistent");
    return [body, ...told];
  });
}

const READINGS: Readonly<Record<string, Reading>> = {
  state: readings.stateOf,
  opening: (history) => [readings.openedAs(history), readings.openingOf(history), readings.originOf(history)],
  usage: (history) => [readings.usageOf(history), readings.sessionsOf(history)],
  sessionsInPlace: readings.sessionsInPlace,
  attempts: (history) => [
    readings.failedAttempts(history, 0),
    madeBy(history, 0),
    Array.from({ length: 80 }, (_, ask) => readings.wasSameWorkAskedAgain(history, ask)),
  ],
  review: (history) => [
    readings.lastFindings(history),
    readings.findingsOwed(history),
    readings.lastReviewRefusal(history),
    readings.changedNothing(history),
  ],
  refusals: (history) => [
    refusalsNotRepeated(history),
    gateRefusalBehindPark(history),
    readWholeChangeRefusedOnceSealed(TEST_PROJECT, history),
  ],
  ending: (history) => [readings.lastEndOf(history), readings.stoppedOf(history)],
  sealedCommit: (history) => [
    lastCommitOfBranch(history),
    isFirstWaitForBranchCommit(history, lastCommitOfBranch(history) ?? SEALED),
  ],
  namesToComeAfter: streamsNamedUntilFirstStart,
  rounds: (history) => listRoundsOfWork(history, { pathsOfLastSeals: new Map(), standing: new Set() }),
  runTimes: (history) => measureRunTimes([history], MS_PER_MINUTE, START),
  report: (history) => reportOf([history]),
  summary: (history) => summaryOf([history], START, LATER),
  evidence: (history) => evidenceOf(TEST_PROJECT.id, [history], LATER),
  recordOfChange: (history) => recordTextOf(TEST_PROJECT, BOOKS, history),
};

describe("what is read of a stream in which processes left by its work were ended and starts of its work were lost", () => {
  const lives = fc.tuple(anyPlan, anyPolicy, fc.array(fc.nat(), { maxLength: 60 }));
  const places = fc.array(fc.nat(), { maxLength: 6 });

  it.each(Object.entries(READINGS))("is the same without those events: %s", async (_name, read) => {
    await fc.assert(
      fc.property(lives, places, ([steps, limits, picks], putAt) => {
        const bodies: unknown[] = walk(steps, limits, picks, true).flatMap(({ events }) => events);
        for (const place of putAt)
          bodies.splice(1 + (place % bodies.length), 0, place % 2 === 0 ? processesEnded : startLost);
        const history = minuteByMinute(...bodies, processesEnded, startLost);
        const without = history.filter(({ body }) => !BESIDE_WORK.has(body.type));
        expect(read(history)).toEqual(read(without));
      }),
    );
  });

  it.each(Object.entries({ ...READINGS, state: leaveOutUrgencyOfState }))(
    "is the same without the events that say it is urgent and take it back: %s",
    async (_name, read) => {
      await fc.assert(
        fc.property(lives, places, ([steps, limits, picks], putAt) => {
          const bodies = walk(steps, limits, picks, true)
            .flatMap(({ events }) => events)
            .filter((body) => !isOfUrgency(body));
          const merged = bodies.findIndex(({ type }) => type === "StreamMerged");
          const upToTrunk = merged === -1 ? bodies.length : merged;
          const saidAt = [...putAt.map((place) => 1 + (place % upToTrunk)), upToTrunk];
          const told: { readonly type: string }[] = [...bodies];
          for (const [index, place] of saidAt.toSorted((one, other) => other - one).entries())
            told.splice(place, 0, index % 2 === 0 ? said : takenBack);
          const history = minuteByMinute(...told);
          const without = history.filter(({ body }) => !isOfUrgency(body));
          expect(history.length).toBe(without.length + saidAt.length);
          expect(read(history)).toEqual(read(without));
        }),
      );
    },
  );

  const { rounds: _roundsTellOfMends, ...otherReadings } = READINGS;

  it.each(Object.entries({ ...otherReadings, state: leaveOutMendOfState }))(
    "is the same without the events that say how a refusal is mended: %s",
    async (_name, read) => {
      await fc.assert(
        fc.property(lives, ([steps, limits, picks]) => {
          const bodies = walk(steps, limits, picks, true).flatMap(({ events }) => events);
          const history = minuteByMinute(...bodies);
          const without = history.filter(({ body }) => !isOfMend(body));
          expect(read(history)).toEqual(read(without));
        }),
      );
    },
  );

  it.each(Object.entries({ ...READINGS, report: leaveOutRoundsOfReport }))(
    "is the same without the events that say its checks were sent, told stuck and went on: %s",
    async (_name, read) => {
      let told = 0;
      await fc.assert(
        fc.property(lives, ([steps, limits, picks]) => {
          const bodies = walk(steps, limits, picks, true)
            .flatMap(({ events }) => events)
            .filter(({ type }) => !TOLD_OF_CHECKS.has(type));
          const history = minuteByMinute(...tellOfChecksWhereTaken(bodies));
          const without = history.filter(({ body }) => !TOLD_OF_CHECKS.has(body.type));
          expect(without.map(({ body }) => body)).toEqual(bodies);
          expect(read(history)).toEqual(read(without));
          told += history.length - without.length;
        }),
      );
      expect(told).toBeGreaterThan(0);
    },
  );

  it("is that the same work was asked again when the stream was taken up, and not of what it asked before or after", () => {
    const [asOfTheRun, asOfTheGates, asOfTheChecks, asTakenUp, asOfTheSeal] = [1, 2, 3, 4, 5];
    const [ran, passed] = upToTheTrunk.slice(1, 3);
    const awaitedOfStep = { type: "ChecksAwaited", purpose: "step" };
    const gaveUp = { type: "StreamParked", reason: "effect_failed", detail: "The remote is away." };
    const stopped = [planned(), started, ran, awaitedOfStep, gaveUp];
    const asksRepeated = (...bodies: unknown[]) =>
      [asOfTheRun, asOfTheGates, asOfTheChecks, asTakenUp, asOfTheSeal].filter((ask) =>
        readings.wasSameWorkAskedAgain(minuteByMinute(...bodies), ask),
      );
    expect(asksRepeated(...stopped, processesEnded)).toEqual([]);
    expect(asksRepeated(...stopped, resumed)).toEqual([asTakenUp]);
    expect(asksRepeated(...stopped, processesEnded, resumed)).toEqual([asTakenUp]);
    expect(asksRepeated(...stopped, startLost)).toEqual([]);
    expect(asksRepeated(...stopped, startLost, resumed)).toEqual([asTakenUp]);
    expect(asksRepeated(...stopped, resumed, startLost)).toEqual([asTakenUp]);
    expect(asksRepeated(...stopped, resumed, processesEnded, said, takenBack)).toEqual([asTakenUp]);
    expect(asksRepeated(...stopped, resumed, passed)).toEqual([asTakenUp]);
    const sentBeforeItStopped = [...stopped.slice(0, -1), checksSentFor("step"), gaveUp];
    expect(asksRepeated(...sentBeforeItStopped)).toEqual([]);
    expect(asksRepeated(...sentBeforeItStopped, resumed)).toEqual([asTakenUp]);
  });

  it("is that it waits for the checks of its sealed commit for the first time, and for the second", () => {
    const isFirstWait = (...bodies: unknown[]) =>
      isFirstWaitForBranchCommit(minuteByMinute(planned(), ...bodies), SEALED);
    expect(isFirstWait(sealed, awaited, processesEnded)).toBe(true);
    expect(isFirstWait(sealed, processesEnded, awaited)).toBe(true);
    expect(isFirstWait(sealed, awaited, startLost)).toBe(true);
    expect(isFirstWait(sealed, awaited, startLost, awaited)).toBe(false);
    expect(isFirstWait(sealed, awaited, said, takenBack)).toBe(true);
    expect(isFirstWait(sealed, awaited, checksSent)).toBe(true);
    expect(isFirstWait(sealed, awaited, checksSent, toldStuck, wentOn)).toBe(true);
    expect(isFirstWait(sealed, awaited, checksSent, toldStuck, wentOn, awaited)).toBe(false);
    expect(isFirstWait(sealed, awaited, checksSent, awaited, checksSent)).toBe(false);
    expect(isFirstWait(sealed, processesEnded, awaited, processesEnded)).toBe(true);
    expect(isFirstWait(sealed, awaited, processesEnded, awaited)).toBe(false);
    expect(isFirstWait(sealed, awaited, processesEnded, awaited, processesEnded)).toBe(false);
  });

  it("is that it waits for the first time also when its round was put off to the trunk, and of the commit that a rebase made", () => {
    const owed = { type: "OwedRoundAwaited" };
    const rebased = { type: "StreamRebased", head: "7".repeat(40) };
    const historyWith = (...bodies: unknown[]) => minuteByMinute(planned(), sealed, ...bodies);
    expect(isFirstWaitForBranchCommit(historyWith(owed), SEALED)).toBe(true);
    expect(isFirstWaitForBranchCommit(historyWith(owed, owed), SEALED)).toBe(false);
    expect(lastCommitOfBranch(historyWith(rebased))).toBe(rebased.head);
    expect(lastCommitOfBranch(historyWith(rebased, sealed))).toBe(SEALED);
    expect(
      isFirstWaitForBranchCommit(historyWith(owed, rebased, owed), CommitIdSchema.parse(rebased.head)),
    ).toBe(true);
    expect(lastCommitOfBranch(minuteByMinute(planned()))).toBeUndefined();
  });

  it("is how long it took to its merge, also when they were ended after it", () => {
    const entered = [planned(), processesEnded, ...upToTheTrunk];
    const endedLater = [...entered, processesEnded, startLost];
    expect(reportOf([minuteByMinute(...entered)]).msToMerge).toBe(7 * MS_PER_MINUTE);
    expect(reportOf([minuteByMinute(...endedLater)]).msToMerge).toBe(7 * MS_PER_MINUTE);
  });

  it("is no step of its owner, whoever is behind the event", () => {
    const history = [
      stored(BOOKS, 1, 1, planned()),
      stored(BOOKS, 2, 2, processesEnded, false),
      stored(BOOKS, 3, 3, processesEnded, true),
      stored(BOOKS, 4, 4, startLost, false),
    ];
    expect(reportOf([history]).owner).toEqual({ resumed: 0, authorized: 0, cancelled: 0, streams: 0 });
  });

  it("is when it last moved, which their ending is not", async () => {
    const updatedAtOf = async (...bodies: unknown[]) => {
      const store = new MemoryStore();
      await store.transaction((tx) => tx.append(minuteByMinute(...bodies)));
      return (await streamOf(testApplication({ store }), TEST_PROJECT, BOOKS))?.updatedAt;
    };
    expect(await updatedAtOf(planned(), processesEnded)).toBe(MS_PER_MINUTE);
    expect(await updatedAtOf(planned(), started, processesEnded, processesEnded)).toBe(2 * MS_PER_MINUTE);
    expect(await updatedAtOf(planned(), started, startLost)).toBe(2 * MS_PER_MINUTE);
    expect(await updatedAtOf(planned(), processesEnded, started)).toBe(3 * MS_PER_MINUTE);
  });
});

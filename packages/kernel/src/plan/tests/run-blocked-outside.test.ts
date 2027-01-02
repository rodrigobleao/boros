import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { evolve } from "../../evolve/evolve.ts";
import { type Policy, PolicySchema } from "../../policy/policy.ts";
import { StreamCommandSchema } from "../../state/commands.ts";
import { StreamEventSchema } from "../../state/events.ts";
import { ABSENT, type StreamState } from "../../state/state.ts";
import { plan, policy, TEST_POLICY } from "../../testing/arbitraries.ts";
import { leaveOutUrgency } from "../../testing/asked-by-nothing.ts";
import {
  addressed,
  cancel,
  effectsOfTurn,
  gaveUp,
  ONE_STEP,
  passed,
  planned,
  ran,
  refusedForGood,
  resume,
  start,
  told,
} from "../../testing/telling.ts";
import { leaveOutTrunkCompared } from "../../testing/trunk-comparisons.ts";
import { apply, commitNumber, type Turn, walk } from "../../testing/walk.ts";
import { MAX_SUMMARY_CHARS } from "../plan.ts";
import { NO_USAGE } from "../run.ts";

const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });

const WHY = "Every program ends with exit code 134 before it prints anything.";
const COSTLY = { ...NO_USAGE, outputTokens: 900, costMicroUsd: 1_500_000, turns: 12 };
const blockedOutside = {
  type: "ReportRun",
  ask: 0,
  outcome: { kind: "blocked_outside", why: WHY },
  usage: COSTLY,
  session: "met-the-fault",
  base: commitNumber(3),
};
const { session: _session, base: _base, ...blockedOutsideWithNoSession } = blockedOutside;
const PARKED_FOR_IT = { type: "StreamParked", reason: "blocked_outside", detail: WHY };
const causeOfRound = (round: Running["refusedRound"]) =>
  round === undefined
    ? { kind: "no_gate" }
    : { kind: "gate", gate: round.gate, judgedBy: round.refusedBy === "checks" ? "checks" : "gates" };

const noTurn = {
  type: "ReportRun",
  ask: 0,
  outcome: { kind: "failed", why: "The session could not start." },
  usage: NO_USAGE,
};

const everyRung = PolicySchema.parse({
  ...TEST_POLICY,
  maxAttemptsPerStep: 1,
  replan: { times: 1 },
  routes: {
    ...TEST_POLICY.routes,
    diagnose: { runtime: "claude", model: "reader" },
    rescue: { runtime: "claude", model: "strongest" },
    compete: [{ runtime: "codex" }],
  },
});

type Running = Extract<StreamState, { status: "running" }>;
type RunThatMetTheFault = { readonly running: Running; readonly turn: Turn; readonly limits: Policy };

async function eachRunThatMetTheFault(check: (seen: RunThatMetTheFault) => void): Promise<void> {
  let seen = 0;
  await fc.assert(
    fc.property(plan, policy, choices, (steps, limits, picks) => {
      for (const { events, after: running } of walk(steps, limits, picks, true)) {
        if (running.status !== "running" || events.length === 0) continue;
        check({ running, turn: apply(running, addressed(running, blockedOutside), limits), limits });
        seen += 1;
      }
    }),
  );
  expect(seen).toBeGreaterThan(0);
}

function whereItStopped(state: StreamState) {
  if (state.status !== "parked") throw new Error(state.status);
  return state.at;
}

describe("a run that says that what stops it is outside its folder, whatever happened to the stream before", () => {
  it("is recorded as that, with all it reported, and parks the stream with its words, with no event of the ladder", async () => {
    await eachRunThatMetTheFault(({ running: { step, attempt, refusedRound }, turn }) => {
      const { usage, session, base } = blockedOutside;
      expect(turn.events).toStrictEqual([
        { type: "RunBlockedOutside", step, attempt, usage, session, base, why: WHY },
        { ...PARKED_FOR_IT, outsideCause: causeOfRound(refusedRound) },
      ]);
      expect(turn.after).toMatchObject({ status: "parked", reason: "blocked_outside", detail: WHY });
      expect(effectsOfTurn(turn)).toEqual([{ kind: "Announce", ending: "parked" }]);
    });
  });

  it("leaves the attempt, the rungs and what was spent as they were before it, and waits for a start", async () => {
    await eachRunThatMetTheFault(({ running, turn }) => {
      const {
        route: _route,
        waitBeforeStart: _wait,
        standsInFor: _standsInFor,
        isToldToGivePlace: _isToldToGivePlace,
        record: _record,
        urgent: _urgent,
        comparedWithTrunk: _compared,
        ...asBeforeTheRun
      } = running;
      expect(whereItStopped(turn.after)).toStrictEqual({
        ...asBeforeTheRun,
        status: "ready",
        session: "met-the-fault",
        interrupted: false,
        faultOutside: WHY,
        runsWithoutTurnInARow: 0,
        hold: undefined,
        letIn: undefined,
      });
    });
  });

  it("is followed, once the stream is taken up, by a run of the same attempt that goes on from its work and its session, or by its analyst when only a place given had put that question off", async () => {
    await eachRunThatMetTheFault(({ running, turn, limits }) => {
      const again = apply(turn.after, { type: "ResumeStream" }, limits);
      expect(again.events).toEqual([{ type: "StreamResumed" }]);
      const stands = leaveOutTrunkCompared(leaveOutUrgency(again.after));
      const { record: _record, ...ready } = { record: undefined, ...stands };
      expect(ready).toStrictEqual({
        ...whereItStopped(turn.after),
        partOfBoros: undefined,
        wasRequestCalledInvalid: false,
        outsideTries: { made: 0, standing: [] },
      });
      const restarted = apply(again.after, { type: "StartWork" }, limits);
      const { step, attempt, feedback, startsClean, waitBeforeStart } = running;
      if (waitBeforeStart.gavePlace !== undefined && restarted.events[0]?.type === "AnalystAsked") {
        expect(running.spentMicroUsd).toBeGreaterThan(running.forecast?.costMicroUsd ?? 0);
        return;
      }
      expect(restarted.events).toMatchObject([{ type: "RunStarted", step, attempt }]);
      const [run] = effectsOfTurn(restarted);
      expect(run).toMatchObject({ kind: "ExecuteRun", step, attempt });
      expect(run).toHaveProperty("continues", {
        interrupted: false,
        faultOutside: WHY,
        session: "met-the-fault",
        ...(feedback === undefined ? {} : { feedback }),
        ...(startsClean ? { clean: true } : {}),
      });
    });
  });
});

describe("the spending of a stream whose run was stopped by something outside its folder", () => {
  const tight = PolicySchema.parse({ ...TEST_POLICY, budget: { streamUsd: 1 } });
  const almostAll = { ...gaveUp, usage: { ...NO_USAGE, costMicroUsd: 999_999, turns: 1 } };

  it("is what it was before a run that cost more than its forecast, and the stream is taken up again and run, with no analyst asked", () => {
    const parked = told(tight, planned(tight), start, almostAll, start, blockedOutside).after;
    expect(parked).toMatchObject({ reason: "blocked_outside", at: { attempt: 2, spentMicroUsd: 999_999 } });
    const again = told(tight, parked, resume, start);
    expect(again.events).toMatchObject([{ type: "RunStarted", attempt: 2 }]);
    expect(told(tight, again.after, ran, passed).after).toMatchObject({
      status: "sealing",
      spentMicroUsd: 999_999,
    });
  });

  it("still counts what the run after it costs", () => {
    const again = told(tight, planned(tight), start, blockedOutside, resume, start, almostAll);
    expect(again.after).toMatchObject({ status: "ready", attempt: 2, spentMicroUsd: 999_999 });
  });
});

describe("a run that says that what stops it is outside its folder", () => {
  it("takes no rung of a stream that has no attempt left and every rung", () => {
    const turn = told(everyRung, planned(everyRung, ONE_STEP), start, blockedOutside);
    expect(turn.events.map(({ type }) => type)).toEqual(["RunBlockedOutside", "StreamParked"]);
    expect(whereItStopped(turn.after)).toMatchObject({
      attempt: 1,
      rescued: false,
      diagnosis: undefined,
      contender: undefined,
      replans: 0,
    });
  });

  it("is not taken for one that gave up, which still gets its retry, nor spares the run after it", () => {
    expect(told(TEST_POLICY, planned(), start, gaveUp).events.map(({ type }) => type)).toEqual([
      "RunFailed",
      "StepRetryGranted",
    ]);
    const again = told(TEST_POLICY, planned(), start, blockedOutside, resume, start, gaveUp);
    expect(again.events.map(({ type }) => type)).toEqual(["RunFailed", "StepRetryGranted"]);
    expect(again.after).toMatchObject({ status: "ready", attempt: 2 });
  });

  it("leaves the session of the run before it when it has none of its own, with what refused that one", () => {
    const before = [start, { ...ran, session: "worker" }, ...refusedForGood, start];
    const parked = told(TEST_POLICY, planned(), ...before, blockedOutsideWithNoSession).after;
    const feedback = { kind: "gate_failed", gate: "tests", detail: "1 failed" };
    expect(whereItStopped(parked)).toMatchObject({ attempt: 2, session: "worker", feedback });
  });

  it("starts the count of runs without a turn over, and is none of them though it reports no turn", () => {
    const limits = PolicySchema.parse({ ...TEST_POLICY, maxRunsWithoutTurn: 2 });
    const once = told(limits, planned(limits), start, noTurn, start).after;
    const turn = told(limits, once, { ...blockedOutside, usage: NO_USAGE });
    expect(turn.events).toMatchObject([{ type: "RunBlockedOutside" }, PARKED_FOR_IT]);
    expect(told(limits, turn.after, resume, start, noTurn).after).toMatchObject({
      status: "ready",
      runsWithoutTurnInARow: 1,
    });
  });

  it("goes on as before the cancel when the parked stream was cancelled too", () => {
    const parked = told(TEST_POLICY, planned(), start, blockedOutside).after;
    expect(told(TEST_POLICY, parked, cancel, resume).after).toEqual(told(TEST_POLICY, parked, resume).after);
  });

  it("ends the stream as cancelled when it is the last word of a run that was told to stop", () => {
    const stopping = told(TEST_POLICY, planned(), start, cancel).after;
    const turn = told(TEST_POLICY, stopping, blockedOutside);
    expect(turn.events).toEqual([
      { type: "WorkStopped", usage: COSTLY, session: "met-the-fault" },
      { type: "StreamParked", reason: "cancelled", detail: "The stream was cancelled." },
    ]);
    expect(turn.after).toMatchObject({ status: "parked", reason: "cancelled" });
  });

  it("counts only for the run that is under way", () => {
    const running = told(TEST_POLICY, planned(), start).after;
    const late = addressed(running, blockedOutside);
    const verifying = told(TEST_POLICY, running, ran).after;
    expect(apply(verifying, late, TEST_POLICY).events).toEqual([]);
    expect(told(TEST_POLICY, verifying, blockedOutside).events).toEqual([]);
  });

  it("cannot follow anything but the start of a run in a log", () => {
    const event = StreamEventSchema.parse({
      type: "RunBlockedOutside",
      step: 0,
      attempt: 1,
      usage: COSTLY,
      why: WHY,
    });
    for (const state of [ABSENT, planned(), told(TEST_POLICY, planned(), start, ran).after]) {
      expect(evolve(state, event)).toMatchObject({ status: "inconsistent", event: "RunBlockedOutside" });
    }
  });
});

describe("the words of a run that something outside its folder stopped", () => {
  const isReportRead = (why: unknown) =>
    StreamCommandSchema.safeParse({ ...blockedOutside, ask: 1, outcome: { kind: "blocked_outside", why } })
      .success;
  const isEventRead = (why: unknown) =>
    StreamEventSchema.safeParse({ type: "RunBlockedOutside", step: 0, attempt: 1, usage: COSTLY, why })
      .success;

  it.each([
    { of: "the report", isRead: isReportRead },
    { of: "the event", isRead: isEventRead },
  ])("are held by $of to the length of a summary, and are never left out", ({ isRead }) => {
    expect(isRead("x".repeat(MAX_SUMMARY_CHARS - 1))).toBe(true);
    expect(isRead("x".repeat(MAX_SUMMARY_CHARS))).toBe(true);
    expect(isRead("x".repeat(MAX_SUMMARY_CHARS + 1))).toBe(false);
    expect(isRead(undefined)).toBe(false);
  });

  it("are whole in the park when they are as long as they may be", () => {
    const why = `${"x".repeat(MAX_SUMMARY_CHARS - 1)}!`;
    const outcome = { kind: "blocked_outside", why };
    const { events } = told(TEST_POLICY, planned(), start, { ...blockedOutside, outcome });
    expect(events).toMatchObject([{ why }, { reason: "blocked_outside", detail: why }]);
    for (const event of events) expect(StreamEventSchema.parse(event)).toEqual(event);
  });
});

import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { evolve } from "../evolve/evolve.ts";
import { NO_USAGE } from "../plan/run.ts";
import { type Policy, PolicySchema } from "../policy/policy.ts";
import type { StreamCommand } from "../state/commands.ts";
import { StreamEventSchema } from "../state/events.ts";
import { ABSENT, type StreamState } from "../state/state.ts";
import { plan, policy, TEST_POLICY } from "../testing/arbitraries.ts";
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
  reviewing,
  start,
  told,
} from "../testing/telling.ts";
import { apply, instantAt, type Turn, walk } from "../testing/walk.ts";

const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });

const SAID = { gate: "install", detail: "The program ended before it said anything." };
const PARKED_FOR_IT = {
  type: "StreamParked",
  reason: "could_not_run",
  detail: "The setup command install could not run: The program ended before it said anything.",
};
const setupCouldNotRun = {
  type: "ReportRun",
  ask: 0,
  outcome: { kind: "setup_could_not_run", ...SAID },
  usage: NO_USAGE,
};
const noTurn = {
  type: "ReportRun",
  ask: 0,
  outcome: { kind: "failed", why: "The session could not start." },
  usage: NO_USAGE,
};

type Ready = Extract<StreamState, { status: "ready" }>;
type Running = Extract<StreamState, { status: "running" }>;

type StartThatMetTheFault = {
  readonly waiting: Ready;
  readonly go: StreamCommand;
  readonly started: Turn;
  readonly running: Running;
  readonly turn: Turn;
  readonly limits: Policy;
};

async function eachStartThatMetTheFault(check: (seen: StartThatMetTheFault) => void): Promise<void> {
  let seen = 0;
  await fc.assert(
    fc.property(plan, policy, choices, (steps, limits, picks) => {
      for (const started of walk(steps, limits, picks, true)) {
        const { before: waiting, command: go, after: running } = started;
        if (waiting.status !== "ready" || running.status !== "running") continue;
        const turn = apply(running, addressed(running, setupCouldNotRun), limits);
        check({ waiting, go, started, running, turn, limits });
        seen += 1;
      }
    }),
  );
  expect(seen).toBeGreaterThan(0);
}

function withoutWhatIsKeptBesideWork<State extends StreamState>({
  record: _record,
  urgent: _urgent,
  comparedWithTrunk: _compared,
  ...doing
}: State) {
  return doing;
}

describe("a setup that could not run before a run, whatever happened to the stream before", () => {
  it("is recorded as that alone and parks the stream, with no event of the ladder and nothing asked but the notice", async () => {
    await eachStartThatMetTheFault(({ waiting, turn }) => {
      const { step, attempt } = waiting;
      expect(turn.events).toStrictEqual([
        { type: "SetupCouldNotRun", step, attempt, ...SAID },
        PARKED_FOR_IT,
      ]);
      expect(effectsOfTurn(turn)).toEqual([{ kind: "Announce", ending: "parked" }]);
    });
  });

  it("leaves the stream as it was before the run started, but for the number of the ask", async () => {
    await eachStartThatMetTheFault(({ waiting, running, turn }) => {
      const [event] = turn.events;
      if (event === undefined) throw new Error("Nothing was recorded.");
      expect(evolve(running, event)).toStrictEqual({ ...waiting, ask: running.ask });
      expect(turn.after).toMatchObject({ status: "parked", reason: "could_not_run" });
      if (turn.after.status !== "parked") throw new Error(turn.after.status);
      expect(turn.after.at).toStrictEqual({
        ...withoutWhatIsKeptBesideWork(waiting),
        letIn: undefined,
        ask: running.ask,
      });
    });
  });

  it("has the stream wait for a start once it is taken up, and ask for the same run then", async () => {
    await eachStartThatMetTheFault(({ waiting, go, started, running, turn, limits }) => {
      const again = apply(turn.after, { type: "ResumeStream" }, limits);
      expect(again.events).toEqual([{ type: "StreamResumed" }]);
      expect(again.after).toStrictEqual({
        ...waiting,
        letIn: undefined,
        partOfBoros: undefined,
        wasRequestCalledInvalid: false,
        ask: running.ask,
      });
      expect(effectsOfTurn(again)).toEqual([]);

      const restarted = apply(again.after, go, limits);
      expect(restarted.events).toEqual(started.events);
      const asked = effectsOfTurn(started).map((effect) => ({ ...effect, ask: running.ask + 1 }));
      expect(asked).toHaveLength(1);
      expect(effectsOfTurn(restarted)).toEqual(asked);
    });
  });
});

describe("a setup that could not run", () => {
  const everyRung = PolicySchema.parse({
    ...TEST_POLICY,
    maxAttemptsPerStep: 1,
    maxRunsWithoutTurn: 1,
    replan: { times: 1 },
    routes: {
      ...TEST_POLICY.routes,
      diagnose: { runtime: "claude", model: "reader" },
      rescue: { runtime: "claude", model: "strongest" },
      compete: [{ runtime: "codex" }],
    },
  });

  it("takes nothing of a stream that has no attempt left and every rung, before its first run", () => {
    const turn = told(everyRung, planned(everyRung, ONE_STEP), start, setupCouldNotRun);
    expect(turn.events).toEqual([{ type: "SetupCouldNotRun", step: 0, attempt: 1, ...SAID }, PARKED_FOR_IT]);
    expect(turn.after).toMatchObject({
      at: {
        status: "ready",
        attempt: 1,
        spentMicroUsd: 0,
        interrupted: false,
        feedback: undefined,
        rescued: false,
        runsWithoutTurnInARow: 0,
      },
    });
  });

  it("does not have the first run told that an earlier one was cut short", () => {
    const again = told(TEST_POLICY, planned(), start, setupCouldNotRun, resume, start);
    const [run] = effectsOfTurn(again);
    expect(run).toMatchObject({ kind: "ExecuteRun", step: 0, attempt: 1 });
    expect(run).not.toHaveProperty("continues");
  });

  it("keeps what refused the attempt before it, its session and what it cost", () => {
    const spent = { ...ran, session: "worker", usage: { ...NO_USAGE, turns: 1, costMicroUsd: 7 } };
    const parked = told(TEST_POLICY, planned(), start, spent, ...refusedForGood, start, setupCouldNotRun);
    const feedback = { kind: "gate_failed", gate: "tests", detail: "1 failed" };
    expect(parked.after).toMatchObject({
      at: { status: "ready", attempt: 2, session: "worker", spentMicroUsd: 7, feedback },
    });
    expect(effectsOfTurn(told(TEST_POLICY, parked.after, resume, start))).toMatchObject([
      { attempt: 2, continues: { interrupted: false, session: "worker", feedback } },
    ]);
  });

  it("leaves the count of runs without a turn where it was", () => {
    const limits = PolicySchema.parse({ ...TEST_POLICY, maxRunsWithoutTurn: 2 });
    const once = told(limits, planned(limits), start, noTurn, start, setupCouldNotRun, resume).after;
    expect(once).toMatchObject({ status: "ready", runsWithoutTurnInARow: 1 });
    expect(told(limits, once, start, noTurn).after).toMatchObject({ reason: "runs_without_turn" });
  });

  it("gives back the hold that the stream had waited for, and those it kept aside", () => {
    const own = { runtime: "claude" };
    const whileHeld = { runtime: "codex" };
    const limits = PolicySchema.parse({
      ...TEST_POLICY,
      routes: { ...TEST_POLICY.routes, implement: { ...own, whileHeld } },
    });
    const hold = { runtime: "claude", until: instantAt(9), why: "out of quota" };
    const putOff = {
      type: "ReportRun",
      ask: 0,
      outcome: { kind: "postponed", until: hold.until, why: hold.why },
      usage: NO_USAGE,
    };
    const waiting = told(limits, planned(limits), start, putOff).after;
    expect(waiting).toMatchObject({ status: "ready", hold, otherHolds: [], interrupted: true });
    const running = told(limits, waiting, { type: "StartWork", held: [hold] }).after;
    expect(running).toMatchObject({ status: "running", route: whileHeld, otherHolds: [hold] });
    expect(told(limits, running, setupCouldNotRun, resume).after).toMatchObject({
      status: "ready",
      hold,
      otherHolds: [],
      interrupted: true,
    });
  });

  it("does not spare the run that comes after it: one that gives up spends its attempt", () => {
    const again = told(TEST_POLICY, planned(), start, setupCouldNotRun, resume, start, gaveUp);
    expect(again.events.map(({ type }) => type)).toEqual(["RunFailed", "StepRetryGranted"]);
    expect(again.after).toMatchObject({ status: "ready", attempt: 2 });
  });

  it("goes on as before the cancel when the parked stream was cancelled too", () => {
    const parked = told(TEST_POLICY, planned(), start, setupCouldNotRun).after;
    expect(told(TEST_POLICY, parked, cancel, resume).after).toEqual(told(TEST_POLICY, parked, resume).after);
  });

  it("counts only for the run that is under way", () => {
    const running = told(TEST_POLICY, planned(), start).after;
    const late = addressed(running, setupCouldNotRun);
    const verifying = told(TEST_POLICY, running, ran).after;
    expect(apply(verifying, late, TEST_POLICY).events).toEqual([]);
    expect(told(TEST_POLICY, verifying, setupCouldNotRun).events).toEqual([]);
    expect(told(TEST_POLICY, verifying, passed).after).toMatchObject({ status: "sealing" });
  });

  it("cannot follow anything but the start of a run in a log", () => {
    const event = StreamEventSchema.parse({ type: "SetupCouldNotRun", step: 0, attempt: 1, ...SAID });
    for (const state of [ABSENT, planned(), told(TEST_POLICY, planned(), start, ran).after]) {
      expect(evolve(state, event)).toMatchObject({ status: "inconsistent", event: "SetupCouldNotRun" });
    }
  });
});

describe("a setup that could not run in a stream that was told to stop meanwhile", () => {
  it("parks the stream as cancelled and nothing else: no session worked for it", () => {
    const stopping = told(TEST_POLICY, planned(), start, cancel).after;
    expect(stopping).toMatchObject({ status: "stopping" });
    const turn = told(TEST_POLICY, stopping, setupCouldNotRun);
    expect(turn.events).toEqual([
      { type: "StreamParked", reason: "cancelled", detail: "The stream was cancelled." },
    ]);
    expect(turn.after).toMatchObject({ status: "parked", reason: "cancelled", at: { spentMicroUsd: 0 } });
  });

  it("is no last word of a review", () => {
    const stopping = told(TEST_POLICY, reviewing(), cancel).after;
    expect(stopping).toMatchObject({ status: "stopping", at: { status: "reviewing" } });
    expect(told(TEST_POLICY, stopping, setupCouldNotRun).events).toEqual([]);
  });
});

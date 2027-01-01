import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { MAX_GATE_NAME_CHARS, MAX_SUMMARY_CHARS } from "../plan/plan.ts";
import { MAX_REMOTE_REFUSAL_DETAIL_CHARS } from "../plan/run.ts";
import { type Policy, PolicySchema } from "../policy/policy.ts";
import { StreamCommandSchema } from "../state/commands.ts";
import { StreamEventSchema } from "../state/events.ts";
import { isUnheldRoundBesideChecks } from "../state/evolution.ts";
import { lastNumberGiven } from "../state/progress.ts";
import type { StreamState } from "../state/state.ts";
import { plan, policy, TEST_POLICY } from "../testing/arbitraries.ts";
import { atItsLimits, filled } from "../testing/limits.ts";
import {
  approved,
  cancel,
  effectsOfTurn,
  gaveUp,
  ONE_STEP,
  passed,
  passedHere,
  planned,
  ran,
  rebasedAs,
  refusedByGate,
  refusedForGood,
  resume,
  reviewing,
  start,
  told,
} from "../testing/telling.ts";
import { apply, commitNumber, type Turn, walk } from "../testing/walk.ts";

const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });
const WALKS_THAT_REACH_A_REBASE = 500;

const REFUSAL = { gate: "tests", detail: "1 failed" };
const SAID = { gate: "rules", detail: "The program ended before it said anything." };
const PARKED_FOR_IT = {
  type: "StreamParked",
  reason: "could_not_run",
  detail: "The gate rules could not run: The program ended before it said anything.",
};
const couldNotRun = { type: "ReportGates", ask: 0, outcome: { kind: "could_not_run", ...SAID } };

const everyRung = PolicySchema.parse({
  ...TEST_POLICY,
  maxAttemptsPerStep: 3,
  gates: { rerunsOnFailure: 3 },
  replan: { times: 1 },
  routes: {
    ...TEST_POLICY.routes,
    diagnose: { runtime: "claude", model: "reader" },
    rescue: { runtime: "claude", model: "strongest" },
    compete: [{ runtime: "codex" }],
  },
});
const lastAttempt = PolicySchema.parse({ ...everyRung, maxAttemptsPerStep: 1 });

const verifying = (limits: Policy = TEST_POLICY): StreamState =>
  told(limits, planned(limits, ONE_STEP), start, { ...ran, session: "worker" }).after;

const reverifying = (limits: Policy = TEST_POLICY): StreamState =>
  told(limits, reviewing(limits), approved, rebasedAs(commitNumber(9))).after;

type Judged = Extract<StreamState, { status: "verifying" | "reverifying" }>;

type RoundThatCouldNotRun = { readonly round: Judged; readonly turn: Turn; readonly limits: Policy };

async function eachRoundThatCouldNotRun(
  status: Judged["status"],
  check: (seen: RoundThatCouldNotRun) => void,
): Promise<void> {
  let seen = 0;
  await fc.assert(
    fc.property(plan, policy, choices, (steps, limits, picks) => {
      for (const { after } of walk(steps, limits, picks, true)) {
        if (after.status !== status) continue;
        const outcome = { kind: "could_not_run", ...SAID } as const;
        const turn = apply(after, { type: "ReportGates", ask: after.ask, outcome }, limits);
        check({ round: after, turn, limits });
        seen += 1;
      }
    }),
    { numRuns: WALKS_THAT_REACH_A_REBASE },
  );
  expect(seen).toBeGreaterThan(0);
}

function besideOnceTakenUp(round: Judged, ask: number): { state: object; effects: object[] } {
  if (!isUnheldRoundBesideChecks(round) || round.unheld.hasPassed) return { state: {}, effects: [] };
  return {
    state: { lastAsk: ask, unheld: { ...round.unheld, ask } },
    effects: [{ kind: "RunGates", purpose: "entry", ask }],
  };
}

describe.each([
  { of: "a step", status: "verifying", purpose: "step" },
  { of: "a stream that was rebased", status: "reverifying", purpose: "integration" },
] as const)(
  "gates of $of that could not run, whatever happened to the stream before",
  ({ status, purpose }) => {
    it("are recorded as that alone and park the stream, with no event of the ladder and no round asked again", async () => {
      await eachRoundThatCouldNotRun(status, ({ turn }) => {
        expect(turn.events).toEqual([{ type: "GatesCouldNotRun", purpose, ...SAID }, PARKED_FOR_IT]);
        expect(effectsOfTurn(turn)).toEqual([{ kind: "Announce", ending: "parked" }]);
      });
    });

    it("leave the attempt, the rungs, what was spent and the refusals in doubt as they were before the round", async () => {
      await eachRoundThatCouldNotRun(status, ({ round, turn }) => {
        if (turn.after.status !== "parked") throw new Error(turn.after.status);
        const { at } = turn.after;
        const { step, attempt, feedback, session, spentMicroUsd, doubts, awaits, plan: steps } = round;
        const { rescued, contender, diagnosis, replans, reviewRound, startsClean, interrupted } = round;
        expect(turn.after.reason).toBe("could_not_run");
        expect(at).toMatchObject({ status, step, attempt, spentMicroUsd, doubts, awaits, plan: steps });
        expect(at).toMatchObject({ feedback, session, rescued, contender, diagnosis, replans });
        expect(at).toMatchObject({ reviewRound, startsClean, interrupted });
      });
    });

    it("are asked for again on the same work when the stream is taken up, with no run and no repair, whatever it spent", async () => {
      await eachRoundThatCouldNotRun(status, ({ round, turn, limits }) => {
        const again = apply(turn.after, { type: "ResumeStream" }, limits);
        expect(again.events).toEqual([{ type: "StreamResumed" }]);
        const ask = lastNumberGiven(round) + 1;
        const forgotten = { letIn: undefined, partOfBoros: undefined, wasRequestCalledInvalid: false };
        const beside = besideOnceTakenUp(round, ask + 1);
        expect(again.after).toEqual({ ...round, ...forgotten, ask, lastAsk: undefined, ...beside.state });
        const kind = round.awaits === "gates" ? "RunGates" : "AwaitChecks";
        const ofMend = round.openMend === undefined ? {} : { mendOpen: true };
        expect(effectsOfTurn(again)).toEqual([{ kind, purpose, ask, ...ofMend }, ...beside.effects]);
      });
    });
  },
);

describe("a round of gates that could not run", () => {
  it.each([
    { left: "every attempt and every rung", limits: everyRung },
    { left: "no attempt and every rung", limits: lastAttempt },
    { left: "what the usual policy gives", limits: TEST_POLICY },
  ])("takes nothing of a stream with $left", ({ limits }) => {
    const step = told(limits, verifying(limits), couldNotRun);
    expect(step.events).toEqual([{ type: "GatesCouldNotRun", purpose: "step", ...SAID }, PARKED_FOR_IT]);
    expect(step.after).toMatchObject({
      status: "parked",
      reason: "could_not_run",
      at: {
        status: "verifying",
        step: 0,
        attempt: 1,
        session: "worker",
        feedback: undefined,
        rescued: false,
      },
    });

    const rebased = told(limits, reverifying(limits), couldNotRun);
    expect(rebased.events).toEqual([
      { type: "GatesCouldNotRun", purpose: "integration", ...SAID },
      PARKED_FOR_IT,
    ]);
    expect(rebased.after).toMatchObject({ at: { status: "reverifying", head: commitNumber(9), attempt: 1 } });
  });

  it("keeps the rescue that has the step, and why the attempt before it was not enough", () => {
    const limits = PolicySchema.parse({
      ...lastAttempt,
      routes: { ...lastAttempt.routes, diagnose: undefined },
    });
    const rescued = told(limits, planned(limits, ONE_STEP), start, gaveUp, start, ran).after;
    const kept = { rescued: true, attempt: 2, feedback: { kind: "run_failed", why: "it does not build" } };
    expect(rescued).toMatchObject({ status: "verifying", ...kept });
    expect(told(limits, rescued, couldNotRun).after).toMatchObject({ at: { status: "verifying", ...kept } });
  });

  it("is asked for again after a cancel of the parked stream too, and lets the work through when it passes", () => {
    const parked = told(TEST_POLICY, verifying(), couldNotRun).after;
    const again = told(TEST_POLICY, parked, cancel, resume);
    expect(effectsOfTurn(again)).toMatchObject([{ kind: "RunGates", purpose: "step" }]);
    expect(told(TEST_POLICY, again.after, passed).after).toMatchObject({ status: "sealing", attempt: 1 });
  });

  it("asks only for the checks at the remote again when those could not run", () => {
    const parked = told(TEST_POLICY, verifying(), passedHere, couldNotRun).after;
    expect(effectsOfTurn(told(TEST_POLICY, parked, resume))).toMatchObject([
      { kind: "AwaitChecks", purpose: "step" },
    ]);
  });

  it("does not hide that a refusal in doubt before it did not repeat", () => {
    const parked = told(TEST_POLICY, verifying(), refusedByGate, couldNotRun).after;
    expect(parked).toMatchObject({ status: "parked", at: { doubts: [REFUSAL] } });
    const through = told(TEST_POLICY, parked, resume, passed);
    expect(through.after).toMatchObject({ status: "sealing", flaked: REFUSAL });
  });

  it("gives a refusal in doubt before it no more rounds than the policy says", () => {
    const again = told(TEST_POLICY, verifying(), refusedByGate, couldNotRun, resume).after;
    const refused = told(TEST_POLICY, again, refusedByGate);
    expect(refused.events.map((event) => event.type)).toEqual(["GatesFailed", "StepRetryGranted"]);
  });

  it("does not spare the work that a gate refuses afterwards: it climbs the ladder from its first attempt", () => {
    const again = told(TEST_POLICY, verifying(), couldNotRun, resume).after;
    const refused = told(TEST_POLICY, again, ...refusedForGood);
    const feedback = { kind: "gate_failed", ...REFUSAL };
    expect(refused.events).toEqual([
      { type: "GatesFailed", purpose: "step", ...REFUSAL },
      {
        type: "StepRetryGranted",
        step: 0,
        attempt: 2,
        feedback,
        rescue: false,
        clean: false,
        newSession: false,
      },
    ]);
  });

  it("counts only for the round that is under way", () => {
    const before = verifying();
    const sealing = told(TEST_POLICY, before, passed).after;
    const outcome = { kind: "could_not_run", ...SAID } as const;
    const ask = "ask" in before ? before.ask : 0;
    expect(apply(sealing, { type: "ReportGates", ask, outcome }, TEST_POLICY).events).toEqual([]);
  });
});

describe("what the park of gates that could not run says", () => {
  const HEADING = "The gate rules could not run: ";
  const ROOM = MAX_SUMMARY_CHARS - HEADING.length;
  const parkOf = (detail: string) => {
    const outcome = { ...couldNotRun.outcome, detail };
    return told(TEST_POLICY, verifying(), { ...couldNotRun, outcome }).events[1];
  };

  it.each([
    { how: "one character less than fits", length: ROOM - 1 },
    { how: "as much as fits", length: ROOM },
  ])("is the name of the gate and all of what was reported, when that is $how", ({ length }) => {
    const detail = `${"x".repeat(length - 1)}!`;
    expect(parkOf(detail)).toMatchObject({ detail: `${HEADING}${detail}` });
  });

  it("is cut at its end, and only by what does not fit", () => {
    expect(parkOf(`first${"x".repeat(ROOM - 5)}!`)).toMatchObject({
      detail: `${HEADING}first${"x".repeat(ROOM - 5)}`,
    });
  });

  it.each([
    { of: "a step", state: verifying() },
    { of: "a rebased stream", state: reverifying() },
  ])(
    "names the gate and begins as the report did when both are as long as they may be, for $of",
    ({ state }) => {
      const ask = "ask" in state ? state.ask : 0;
      const longest = atItsLimits(StreamCommandSchema.parse({ ...couldNotRun, ask }));
      const gate = filled("rules", MAX_GATE_NAME_CHARS);
      const detail = filled(SAID.detail, MAX_REMOTE_REFUSAL_DETAIL_CHARS);
      expect(longest).toMatchObject({ outcome: { kind: "could_not_run", gate, detail } });

      const { events } = apply(state, longest, TEST_POLICY);
      expect(events).toMatchObject([
        { type: "GatesCouldNotRun", gate, detail },
        {
          type: "StreamParked",
          reason: "could_not_run",
          detail: `The gate ${gate} could not run: ${detail}`.slice(0, MAX_SUMMARY_CHARS),
        },
      ]);
      for (const event of events) expect(StreamEventSchema.parse(event)).toEqual(event);
    },
  );

  it("holds the gate and the detail of the report to the limits of a refusal", () => {
    const isRead = (part: object) =>
      StreamCommandSchema.safeParse({ ...couldNotRun, ask: 1, outcome: { ...couldNotRun.outcome, ...part } })
        .success;
    expect(isRead({ gate: "g".repeat(MAX_GATE_NAME_CHARS) })).toBe(true);
    expect(isRead({ gate: "g".repeat(MAX_GATE_NAME_CHARS + 1) })).toBe(false);
    expect(isRead({ gate: "" })).toBe(false);
    expect(isRead({ detail: "x".repeat(MAX_REMOTE_REFUSAL_DETAIL_CHARS) })).toBe(true);
    expect(isRead({ detail: "x".repeat(MAX_REMOTE_REFUSAL_DETAIL_CHARS + 1) })).toBe(false);
  });
});

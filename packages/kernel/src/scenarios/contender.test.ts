import { describe, expect, it } from "vitest";
import { EffectSchema } from "../effects/effects.ts";
import type { Feedback } from "../plan/run.ts";
import { type Policy, PolicySchema } from "../policy/policy.ts";
import { selectStartable } from "../scheduling/schedule.ts";
import { StreamIdSchema } from "../shared/ids.ts";
import { StreamEventSchema } from "../state/events.ts";
import { TEST_POLICY } from "../testing/arbitraries.ts";
import {
  cancel,
  diagnosed,
  effectsOfTurn,
  FORECAST_OF_TEST_POLICY,
  gaveUp,
  noDiagnosis,
  noPlan,
  ONE_STEP,
  passed,
  planned,
  ran,
  refusedByGate,
  resume,
  saidStop,
  sealed,
  start,
  stoppedRun,
  TWO_STEPS,
  told,
} from "../testing/telling.ts";
import { DIAGNOSIS, FINDING, instantAt } from "../testing/walk.ts";

const strongest = { runtime: "claude", model: "the-strongest" };
const another = { runtime: "claude", model: "another" };
const third = { runtime: "scripted", model: "a-third" };

/** A policy that names some of the rungs, with gates that are believed at once. */
function naming(routes: object, rest: object = {}): Policy {
  return PolicySchema.parse({
    ...TEST_POLICY,
    gates: { rerunsOnFailure: 0 },
    ...rest,
    routes: { ...TEST_POLICY.routes, ...routes },
  });
}

/** Two contenders and nothing else: no diagnosis, no rescue and no new plan. */
const TWO_CONTENDERS = naming({ compete: [another, third] }, { replan: { times: 0 } });

const EVERY_RUNG = naming({ diagnose: strongest, rescue: strongest, compete: [another, third] });

const GAVE_UP: Feedback = { kind: "run_failed", why: "it does not build" };
const REFUSED: Feedback = { kind: "gate_failed", gate: "tests", detail: "1 failed" };
const _SENT_BACK: Feedback = { kind: "review_rejected", findings: [FINDING] };

describe("a stream in the hands of a contender", () => {
  const held = told(
    EVERY_RUNG,
    told(EVERY_RUNG, planned(EVERY_RUNG, TWO_STEPS), start, gaveUp, start, gaveUp).after,
    diagnosed,
    start,
    gaveUp,
    start,
    ran,
    passed,
    sealed,
  ).after;

  it("stays there when a later step fails an attempt, and goes on from the work with what was wrong", () => {
    const again = told(EVERY_RUNG, held, start, gaveUp);
    expect(again.events).toMatchObject([
      { type: "RunFailed" },
      { type: "StepRetryGranted", step: 1, attempt: 2, rescue: false, clean: false, newSession: false },
    ]);
    expect(again.events[1]).not.toHaveProperty("contender");
    expect(again.after).toMatchObject({ contender: 0, feedback: GAVE_UP, startsClean: false });
    const retried = told(EVERY_RUNG, again.after, start);
    expect(retried.events).toEqual([{ type: "RunStarted", step: 1, attempt: 2, route: another }]);
  });

  it("goes on to the next contender, and not back to the first, when its run was stopped and the stream taken up again", () => {
    // Two attempts fail, the first contender is handed the step, and its owner stops the stream in the middle of that run.
    const handed = told(
      TWO_CONTENDERS,
      planned(TWO_CONTENDERS, ONE_STEP),
      start,
      gaveUp,
      start,
      ran,
      refusedByGate,
    );
    expect(handed.events).toMatchObject([
      { type: "GatesFailed" },
      { type: "StepRetryGranted", contender: 0 },
    ]);
    const stopped = told(TWO_CONTENDERS, handed.after, start, cancel, stoppedRun);
    expect(stopped.after).toMatchObject({ status: "parked", reason: "cancelled", at: { contender: 0 } });

    // Taken up again, the stream is where it stopped: the run of the first contender goes on from its work.
    const again = told(TWO_CONTENDERS, stopped.after, resume, start);
    expect(again.events).toEqual([{ type: "RunStarted", step: 0, attempt: 3, route: another }]);
    expect(again.after).toMatchObject({ contender: 0, interrupted: true });

    // That run fails too. The first contender had its one attempt, so the second is next, and then nothing.
    const next = told(TWO_CONTENDERS, again.after, gaveUp);
    expect(next.events).toMatchObject([
      { type: "RunFailed", attempt: 3 },
      { type: "StepRetryGranted", attempt: 4, contender: 1, clean: true, newSession: true },
    ]);
    const last = told(TWO_CONTENDERS, next.after, start, gaveUp);
    expect(last.events).toMatchObject([
      { type: "RunFailed" },
      { type: "AnalystAskedAtLadderEnd", feedback: GAVE_UP },
    ]);
  });

  it("goes back to the usual route, with every rung anew, when it stops and is taken up again", () => {
    const tried = told(EVERY_RUNG, held, start, gaveUp, start, gaveUp, noDiagnosis, start, gaveUp);
    expect(tried.after).toMatchObject({
      status: "replanning",
      contender: 1,
      rescued: true,
      startsClean: true,
    });
    const parked = told(EVERY_RUNG, tried.after, noPlan, saidStop);
    expect(parked.after).toMatchObject({ status: "parked", reason: "attempts_exhausted" });

    const again = told(EVERY_RUNG, parked.after, resume);
    expect(again.after).toMatchObject({
      status: "ready",
      step: 1,
      attempt: 1,
      rescued: false,
      contender: undefined,
      startsClean: false,
      diagnosis: undefined,
      feedback: GAVE_UP,
    });
    const usual = told(EVERY_RUNG, again.after, start);
    expect(usual.events).toMatchObject([{ type: "RunStarted", route: TEST_POLICY.routes.implement }]);
    expect(effectsOfTurn(usual)[0]).toHaveProperty("continues", { interrupted: false, feedback: GAVE_UP });
  });

  it("is waited for by the scheduler on the runtime of that contender, and on no other", () => {
    const id = StreamIdSchema.parse("held");
    const hold = (runtime: string) => ({ runtime, until: instantAt(40), why: "out of quota" });
    const onHold = (runtime: string) => ({
      id: StreamIdSchema.parse(`waits-for-${runtime}`),
      state: { ...planned(EVERY_RUNG), hold: hold(runtime) },
    });
    const first = { id, state: held };
    // A stream that waits for a start goes to the usual route, which is on the scripted runtime.
    const [onClaude, onScripted] = [onHold("claude"), onHold("scripted")];
    expect(selectStartable([onClaude, first], EVERY_RUNG, instantAt(10))).toEqual([onClaude.id]);
    expect(selectStartable([onScripted, first], EVERY_RUNG, instantAt(10))).toEqual([id]);
  });
});

describe("what the ladder writes down", () => {
  it("starts at nothing for a stream that was just planned", () => {
    expect(planned()).toStrictEqual({
      status: "ready",
      intent: "a request",
      plan: TWO_STEPS,
      assumptions: [],
      step: 0,
      attempt: 1,
      spentMicroUsd: 0,
      forecast: FORECAST_OF_TEST_POLICY,
      orderToGoOn: "none",
      movement: {
        moved: { steps: [], findings: [], checks: [] },
        movedSinceAnyAnalyst: { steps: [], findings: [], checks: [], refusals: [] },
        openFindings: [],
        refusals: [],
        refusalsOfStep: [],
      },
      session: undefined,
      feedback: undefined,
      interrupted: false,
      faultOutside: undefined,
      partOfBoros: undefined,
      rescued: false,
      reviewRound: 0,
      flaked: undefined,
      diagnosis: undefined,
      contender: undefined,
      startsClean: false,
      refusedRound: undefined,
      openMend: undefined,
      owedRound: "none",
      outsideTries: { made: 0, standing: [] },
      replans: 0,
      runsWithoutTurnInARow: 0,
      wasRequestCalledInvalid: false,
      passedTimeLimit: false,
      allSealed: false,
      outsideOfSteps: [],
      assessed: undefined,
      letIn: undefined,
      ask: 0,
      otherHolds: [],
      hold: undefined,
    });
  });

  it("is taken and given back by the log, and by what carries the effects out", () => {
    const granted = { type: "StepRetryGranted", step: 0, attempt: 4, feedback: REFUSED, rescue: false };
    const handed = { ...granted, contender: 1, clean: true };
    expect(StreamEventSchema.parse(handed)).toEqual({ ...handed, newSession: false });
    expect(StreamEventSchema.safeParse({ ...handed, contender: -1 }).success).toBe(false);

    const run = {
      kind: "ExecuteRun",
      ask: 3,
      step: 0,
      attempt: 3,
      title: "Add the file",
      instructions: "Write it.",
      intent: "a request",
      steps: 1,
      route: strongest,
      continues: { interrupted: false, feedback: REFUSED, clean: true },
      diagnosis: DIAGNOSIS,
    };
    const { continues, diagnosis, attempt, title, instructions, steps, ...step } = run;
    const diagnose = {
      ...step,
      kind: "DiagnoseStep",
      attempt,
      title,
      instructions,
      steps,
      feedback: REFUSED,
    };
    const replan = { ...step, kind: "ReplanWork", plan: ONE_STEP, feedback: REFUSED, diagnosis };
    for (const effect of [
      run,
      diagnose,
      replan,
      { ...diagnose, notBefore: 40 },
      { ...replan, notBefore: 40 },
    ]) {
      expect(EffectSchema.parse(effect)).toEqual(effect);
    }
    expect(continues.clean).toBe(true);
    expect(EffectSchema.safeParse({ ...diagnose, feedback: undefined }).success).toBe(false);
    expect(EffectSchema.safeParse({ ...replan, plan: [] }).success).toBe(false);
  });
});

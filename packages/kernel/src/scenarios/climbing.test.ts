import { describe, expect, it } from "vitest";
import { evolve } from "../evolve/evolve.ts";
import type { Feedback } from "../plan/run.ts";
import { type Policy, PolicySchema } from "../policy/policy.ts";
import { StreamEventSchema } from "../state/events.ts";
import { TEST_POLICY } from "../testing/arbitraries.ts";
import {
  approved,
  changed,
  clashed,
  diagnosed,
  effectsOfTurn,
  gaveUp,
  ONE_STEP,
  passed,
  planned,
  ran,
  refusedByGate,
  rejected,
  reviewing,
  sealed,
  start,
  TWO_STEPS,
  told,
} from "../testing/telling.ts";
import { DIAGNOSIS, FINDING } from "../testing/walk.ts";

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

const EVERY_RUNG = naming({ diagnose: strongest, rescue: strongest, compete: [another, third] });

const GAVE_UP: Feedback = { kind: "run_failed", why: "it does not build" };
const REFUSED: Feedback = { kind: "gate_failed", gate: "tests", detail: "1 failed" };
const SENT_BACK: Feedback = { kind: "review_rejected", findings: [FINDING] };

describe("a step that keeps failing, under a policy that names every rung", () => {
  // The runs before the rescue leave a session, which a run that starts clean must not pick up.
  const worked = { ...ran, session: "worker" };
  const failing = told(
    EVERY_RUNG,
    planned(EVERY_RUNG, ONE_STEP),
    start,
    gaveUp,
    start,
    worked,
    refusedByGate,
  );

  it("is diagnosed first, by someone who is told the step, its attempts and the failure", () => {
    expect(failing.events).toEqual([
      { type: "GatesFailed", purpose: "step", gate: "tests", detail: "1 failed" },
      { type: "DiagnosisStarted", step: 0, feedback: REFUSED, route: strongest },
    ]);
    expect(failing.after).toMatchObject({
      status: "diagnosing",
      route: strongest,
      failure: REFUSED,
      attempt: 2,
    });
    expect(effectsOfTurn(failing)).toEqual([
      {
        kind: "DiagnoseStep",
        ask: 4,
        step: 0,
        attempt: 2,
        title: "Add the file",
        instructions: "Write it.",
        intent: "a request",
        steps: 1,
        route: strongest,
        feedback: REFUSED,
      },
    ]);
  });

  it("is asked of the step the stream is at, and of no other step of its plan", () => {
    const first = told(EVERY_RUNG, planned(EVERY_RUNG, TWO_STEPS), start, gaveUp, start, gaveUp);
    expect(effectsOfTurn(first)).toMatchObject([
      { kind: "DiagnoseStep", step: 0, title: "Add the file", instructions: "Write it.", steps: 2 },
    ]);
    const second = told(
      EVERY_RUNG,
      planned(EVERY_RUNG, TWO_STEPS),
      start,
      ran,
      passed,
      sealed,
      start,
      gaveUp,
      start,
      gaveUp,
    );
    expect(effectsOfTurn(second)).toMatchObject([
      { kind: "DiagnoseStep", step: 1, title: "Use the file", instructions: "Call it.", steps: 2 },
    ]);
  });

  it("goes to the rescue with the diagnosis, in a clean workspace and with no session to pick up", () => {
    const handed = told(EVERY_RUNG, failing.after, diagnosed);
    expect(handed.events).toMatchObject([
      { type: "StepDiagnosed", step: 0, ...DIAGNOSIS },
      {
        type: "StepRetryGranted",
        step: 0,
        attempt: 3,
        feedback: REFUSED,
        rescue: true,
        clean: true,
        newSession: true,
      },
    ]);
    expect(handed.after).toMatchObject({
      status: "ready",
      rescued: true,
      startsClean: true,
      session: undefined,
    });

    const rescue = told(EVERY_RUNG, handed.after, start);
    expect(rescue.events).toEqual([{ type: "RunStarted", step: 0, attempt: 3, route: strongest }]);
    expect(effectsOfTurn(rescue)).toMatchObject([
      { kind: "ExecuteRun", attempt: 3, route: strongest, diagnosis: DIAGNOSIS },
    ]);
    expect(effectsOfTurn(rescue)[0]).toHaveProperty("continues", {
      interrupted: false,
      feedback: REFUSED,
      clean: true,
    });
  });

  it("goes to each contender in turn, told the diagnosis and nothing of what the others did", () => {
    const handed = told(EVERY_RUNG, failing.after, diagnosed, start, gaveUp);
    expect(handed.events).toMatchObject([
      { type: "RunFailed", attempt: 3 },
      {
        type: "StepRetryGranted",
        attempt: 4,
        feedback: GAVE_UP,
        rescue: false,
        contender: 0,
        clean: true,
        newSession: true,
      },
    ]);
    expect(handed.after).toMatchObject({
      status: "ready",
      contender: 0,
      feedback: undefined,
      session: undefined,
    });

    const first = told(EVERY_RUNG, handed.after, start);
    expect(first.events).toEqual([{ type: "RunStarted", step: 0, attempt: 4, route: another }]);
    expect(effectsOfTurn(first)).toMatchObject([
      { kind: "ExecuteRun", route: another, diagnosis: DIAGNOSIS },
    ]);
    // It is told that others tried and that their work was put aside, and not what stopped them.
    expect(effectsOfTurn(first)[0]).toHaveProperty("continues", { interrupted: false, clean: true });

    const second = told(EVERY_RUNG, first.after, ran, refusedByGate, start);
    expect(second.events).toEqual([{ type: "RunStarted", step: 0, attempt: 5, route: third }]);
    expect(second.after).toMatchObject({ contender: 1, rescued: true });
    expect(effectsOfTurn(second)[0]).toHaveProperty("continues", { interrupted: false, clean: true });
  });

  it("stays with the contender whose work passes, which starts the next step as a first step is started", () => {
    const won = told(
      EVERY_RUNG,
      told(EVERY_RUNG, planned(EVERY_RUNG, TWO_STEPS), start, gaveUp, start, gaveUp).after,
      diagnosed,
      start,
      gaveUp,
      start,
      ran,
      passed,
      sealed,
    );
    expect(won.after).toMatchObject({
      status: "ready",
      step: 1,
      attempt: 1,
      contender: 0,
      rescued: true,
      diagnosis: undefined,
      startsClean: false,
    });
    const next = told(EVERY_RUNG, won.after, start);
    expect(next.events).toEqual([{ type: "RunStarted", step: 1, attempt: 1, route: another }]);
    expect(effectsOfTurn(next)[0]).not.toHaveProperty("diagnosis");
  });
});

describe("a change that is committed and sent back", () => {
  const twoRounds = naming({ diagnose: strongest, rescue: strongest, compete: [another] });

  it("is handed to the rescue after its rounds, which goes on from the commit with what the reviews found", () => {
    const worked = { ...ran, session: "worker" };
    const handed = told(
      twoRounds,
      reviewing(twoRounds),
      rejected,
      start,
      worked,
      passed,
      sealed,
      changed(),
      rejected,
    );
    expect(handed.events).toMatchObject([
      { type: "ReviewRejected", round: 2 },
      {
        type: "StepRetryGranted",
        attempt: 1,
        feedback: SENT_BACK,
        rescue: true,
        clean: false,
        newSession: true,
      },
    ]);
    expect(handed.after).toMatchObject({
      status: "ready",
      rescued: true,
      startsClean: false,
      allSealed: true,
    });
    const rescue = told(twoRounds, handed.after, start);
    expect(effectsOfTurn(rescue)[0]).toHaveProperty("continues", {
      interrupted: false,
      feedback: SENT_BACK,
    });
  });

  it("goes on in the same session when the rescue is of the model that wrote the change", () => {
    const sameModel = naming({ implement: strongest, rescue: strongest }, { maxAttemptsPerStep: 1 });
    const worked = { ...ran, session: "worker" };
    const begun = told(sameModel, planned(sameModel, ONE_STEP), start, worked, passed, sealed, changed());
    const rescue = told(sameModel, begun.after, approved, clashed, start);
    expect(rescue.after).toMatchObject({ status: "running", rescued: true });
    expect(effectsOfTurn(rescue)[0]).toHaveProperty("continues", {
      interrupted: false,
      feedback: { kind: "conflict" },
      session: "worker",
    });
  });

  it("starts clean with no session, also when an older log says only that the workspace is put aside", () => {
    const worked = { ...ran, session: "worker" };
    const working = told(twoRounds, planned(twoRounds, ONE_STEP), start, worked).after;
    const older = { type: "StepRetryGranted", step: 0, attempt: 2, feedback: REFUSED, clean: true };
    expect(evolve(working, StreamEventSchema.parse(older))).toMatchObject({
      status: "ready",
      session: undefined,
    });
    expect(evolve(working, StreamEventSchema.parse({ ...older, clean: false }))).toMatchObject({
      session: "worker",
    });
  });

  it("has its analyst asked when a run that repairs it runs out of attempts after the rescue, and is never diagnosed", () => {
    const repairing = told(twoRounds, reviewing(twoRounds), rejected, start, gaveUp, start, gaveUp);
    expect(repairing.events).toMatchObject([
      { type: "RunFailed" },
      { type: "StepRetryGranted", attempt: 3, rescue: true, clean: false, newSession: true },
    ]);
    const asked = told(twoRounds, repairing.after, start, gaveUp);
    expect(asked.events).toMatchObject([
      { type: "RunFailed" },
      { type: "AnalystAskedAtLadderEnd", feedback: GAVE_UP },
    ]);
  });
});

import { describe, expect, it } from "vitest";
import { type Policy, PolicySchema } from "../policy/policy.ts";
import { holdsOf, selectStartable } from "../scheduling/schedule.ts";
import { StreamIdSchema } from "../shared/ids.ts";
import { TEST_POLICY } from "../testing/arbitraries.ts";
import {
  addressed,
  cancel,
  diagnosed,
  effectsOfTurn,
  gaveUp,
  noDiagnosis,
  ONE_STEP,
  planned,
  resume,
  start,
  stoppedDiagnosis,
  stoppedPlan,
  told,
} from "../testing/telling.ts";
import { apply, askOf, DIAGNOSIS, instantAt, usageAt } from "../testing/walk.ts";
import { StreamCommandSchema } from "./commands.ts";
import { decide } from "./decide.ts";
import { StreamEventSchema } from "./events.ts";
import { evolve } from "./evolve.ts";
import {
  MAX_DIAGNOSIS_ADVICE_CHARS,
  MAX_DIAGNOSIS_CAUSE_CHARS,
  MAX_DIAGNOSIS_EVIDENCE_CHARS,
  NO_USAGE,
} from "./run.ts";
import type { StreamState } from "./state.ts";

const strongest = { runtime: "claude", model: "the-strongest" };
const GAVE_UP = { kind: "run_failed", why: "it does not build" } as const;

function naming(routes: object, rest: object = {}): Policy {
  return PolicySchema.parse({
    ...TEST_POLICY,
    maxAttemptsPerStep: 1,
    ...rest,
    routes: { ...TEST_POLICY.routes, ...routes },
  });
}

/** A policy whose only rung is the diagnosis, and one where the rescue comes after it. */
const ONLY_DIAGNOSIS = naming({ diagnose: strongest }, { replan: { times: 0 } });
const THEN_RESCUE = naming({ diagnose: strongest, rescue: strongest });

/** A stream whose only attempt at its step gave up, waiting to hear why. */
const diagnosing = (limits: Policy): StreamState =>
  told(limits, planned(limits, ONE_STEP), start, gaveUp).after;

const postponed = {
  type: "ReportDiagnosis",
  ask: 0,
  outcome: { kind: "postponed", until: instantAt(40), why: "out of quota" },
  usage: usageAt(1),
};

describe("the diagnosis of a step", () => {
  it("is asked when a run gave up as when the gates refused, and holds one of the places of the policy", () => {
    const turn = told(THEN_RESCUE, planned(THEN_RESCUE, ONE_STEP), start, gaveUp);
    expect(turn.events).toMatchObject([
      { type: "RunFailed" },
      { type: "DiagnosisStarted", step: 0, feedback: GAVE_UP, route: strongest },
    ]);
    expect(turn.after).toMatchObject({
      status: "diagnosing",
      failure: GAVE_UP,
      diagnosis: { kind: "missing" },
      hold: undefined,
    });
    const waiting = { id: StreamIdSchema.parse("waiting"), state: planned(THEN_RESCUE) };
    const busy = { id: StreamIdSchema.parse("busy"), state: turn.after };
    const oneAtATime = PolicySchema.parse({ ...THEN_RESCUE, maxConcurrentStreams: 1 });
    expect(selectStartable([busy, waiting], oneAtATime, instantAt(0))).toEqual([]);
  });

  it("is kept with what it cost, and the step goes on to the next rung with it", () => {
    const before = diagnosing(THEN_RESCUE);
    const turn = told(THEN_RESCUE, before, diagnosed);
    expect(turn.events).toEqual([
      { type: "StepDiagnosed", step: 0, ...DIAGNOSIS, usage: usageAt(1) },
      {
        type: "StepRetryGranted",
        step: 0,
        attempt: 2,
        feedback: GAVE_UP,
        rescue: true,
        clean: true,
        newSession: true,
      },
    ]);
    expect(turn.after).toMatchObject({
      status: "ready",
      diagnosis: { kind: "found", ...DIAGNOSIS },
      spentMicroUsd: usageAt(1).costMicroUsd,
    });
    expect(turn.after).not.toHaveProperty("failure");
    expect(turn.after).not.toHaveProperty("route");
  });

  it("does not stop the ladder when it fails: the step goes on without one, and is not diagnosed again", () => {
    const turn = told(THEN_RESCUE, diagnosing(THEN_RESCUE), noDiagnosis);
    expect(turn.events).toEqual([
      { type: "DiagnosisFailed", step: 0, why: "nothing", usage: usageAt(1) },
      {
        type: "StepRetryGranted",
        step: 0,
        attempt: 2,
        feedback: GAVE_UP,
        rescue: true,
        clean: true,
        newSession: true,
      },
    ]);
    expect(turn.after).toMatchObject({
      status: "ready",
      diagnosis: { kind: "missing" },
      spentMicroUsd: usageAt(1).costMicroUsd,
    });
    const rescue = told(THEN_RESCUE, turn.after, start);
    expect(effectsOfTurn(rescue)[0]).not.toHaveProperty("diagnosis");
    const parked = told(THEN_RESCUE, rescue.after, gaveUp);
    expect(parked.events.map((event) => event.type)).toEqual(["RunFailed", "ReplanningStarted"]);
  });

  it("waits for its runtime when that one cannot take the work, and is asked again not before the instant it gave", () => {
    const before = diagnosing(THEN_RESCUE);
    const turn = told(THEN_RESCUE, before, postponed);
    expect(turn.events).toEqual([
      {
        type: "DiagnosisPostponed",
        step: 0,
        runtime: "claude",
        until: instantAt(40),
        why: "out of quota",
        usage: usageAt(1),
      },
    ]);
    const hold = { runtime: "claude", until: instantAt(40), why: "out of quota" };
    expect(turn.after).toMatchObject({
      status: "diagnosing",
      hold,
      diagnosis: { kind: "missing" },
      spentMicroUsd: usageAt(1).costMicroUsd,
    });
    expect(askOf(turn.after)).toBe(askOf(before) + 1);
    expect(effectsOfTurn(turn)).toMatchObject([
      { kind: "DiagnoseStep", ask: askOf(turn.after), notBefore: instantAt(40) },
    ]);
    expect(
      holdsOf([{ id: StreamIdSchema.parse("held"), state: turn.after }])
        .get("claude")
        ?.get(undefined),
    ).toBe(instantAt(40));

    // The answer that comes after the wait leaves no hold behind.
    const answered = told(ONLY_DIAGNOSIS, turn.after, diagnosed);
    expect(answered.after).toMatchObject({ status: "parked", at: { status: "diagnosing", hold: undefined } });
  });

  it("parks the stream for its attempts when no other rung is named, and is asked anew once the stream is taken up", () => {
    const parked = told(ONLY_DIAGNOSIS, diagnosing(ONLY_DIAGNOSIS), diagnosed);
    expect(parked.events).toMatchObject([
      { type: "StepDiagnosed" },
      { type: "StreamParked", reason: "attempts_exhausted", detail: "it does not build" },
    ]);
    const again = told(ONLY_DIAGNOSIS, parked.after, resume);
    expect(again.after).toMatchObject({
      status: "ready",
      attempt: 1,
      diagnosis: undefined,
      feedback: GAVE_UP,
    });
    expect(again.after).not.toHaveProperty("failure");
    const failed = told(ONLY_DIAGNOSIS, again.after, start, gaveUp);
    expect(failed.events.map((event) => event.type)).toEqual(["RunFailed", "DiagnosisStarted"]);
  });

  it("is paid out of the money of the stream, which is parked when the diagnosis took the last of it", () => {
    const tight = naming({ diagnose: strongest, rescue: strongest }, { budget: { streamUsd: 0.05 } });
    const costly = { ...diagnosed, usage: { ...NO_USAGE, costMicroUsd: 50_000 } };
    const turn = told(tight, diagnosing(tight), costly);
    expect(turn.events).toMatchObject([
      { type: "StepDiagnosed" },
      { type: "StreamParked", reason: "budget_exhausted" },
    ]);
    const cheaper = { ...diagnosed, usage: { ...NO_USAGE, costMicroUsd: 49_999 } };
    expect(told(tight, diagnosing(tight), cheaper).events).toMatchObject([
      { type: "StepDiagnosed" },
      { type: "StepRetryGranted" },
    ]);
  });

  it("is stopped like any work of an agent, and asked again when the stream is taken up", () => {
    const before = diagnosing(THEN_RESCUE);
    const stopping = told(THEN_RESCUE, before, cancel);
    expect(stopping.after).toMatchObject({ status: "stopping", at: { status: "diagnosing" } });
    expect(apply(stopping.after, addressed(stopping.after, stoppedPlan), THEN_RESCUE).events).toEqual([]);

    const stopped = told(THEN_RESCUE, stopping.after, stoppedDiagnosis);
    expect(stopped.events).toMatchObject([
      { type: "WorkStopped" },
      { type: "StreamParked", reason: "cancelled" },
    ]);
    const again = told(THEN_RESCUE, stopped.after, resume);
    expect(again.after).toMatchObject({ status: "diagnosing", failure: GAVE_UP, route: strongest });
    expect(effectsOfTurn(again)).toMatchObject([{ kind: "DiagnoseStep", ask: askOf(again.after), step: 0 }]);
    expect(askOf(again.after)).toBeGreaterThan(askOf(before));
  });

  it("is not asked again by taking the stream up when the stream has nothing left to spend", () => {
    const tight = naming({ diagnose: strongest }, { budget: { streamUsd: 0.05 } });
    const lastWord = { ...stoppedDiagnosis, usage: { ...NO_USAGE, costMicroUsd: 50_000 } };
    const stopped = told(tight, diagnosing(tight), cancel, lastWord).after;
    expect(decide(stopped, { type: "ResumeStream" }, tight)).toEqual({
      ok: false,
      refusal: { reason: "budget_exhausted", status: "parked" },
    });
  });

  it("is answered only by a stream that waits for one", () => {
    const running = told(THEN_RESCUE, planned(THEN_RESCUE), start).after;
    expect(decide(running, addressed(running, diagnosed), THEN_RESCUE)).toEqual({
      ok: false,
      refusal: { reason: "stale_report", status: "running" },
    });
  });

  it("is a fact that the log takes and gives back, within the sizes of a diagnosis", () => {
    const events = [
      { type: "DiagnosisStarted", step: 0, feedback: GAVE_UP, route: strongest },
      { type: "StepDiagnosed", step: 0, ...DIAGNOSIS, usage: NO_USAGE },
      { type: "DiagnosisFailed", step: 0, why: "nothing", usage: NO_USAGE },
      { type: "DiagnosisPostponed", step: 0, runtime: "claude", until: 40, why: "quota", usage: NO_USAGE },
    ];
    for (const event of events) expect(StreamEventSchema.parse(event)).toEqual(event);

    const report = (part: object) =>
      StreamCommandSchema.safeParse({
        type: "ReportDiagnosis",
        ask: 1,
        outcome: { kind: "diagnosed", ...DIAGNOSIS, ...part },
        usage: NO_USAGE,
      }).success;
    expect(report({})).toBe(true);
    expect(report({ cause: "c".repeat(MAX_DIAGNOSIS_CAUSE_CHARS) })).toBe(true);
    expect(report({ cause: "c".repeat(MAX_DIAGNOSIS_CAUSE_CHARS + 1) })).toBe(false);
    expect(report({ evidence: "e".repeat(MAX_DIAGNOSIS_EVIDENCE_CHARS) })).toBe(true);
    expect(report({ evidence: "e".repeat(MAX_DIAGNOSIS_EVIDENCE_CHARS + 1) })).toBe(false);
    expect(report({ advice: "a".repeat(MAX_DIAGNOSIS_ADVICE_CHARS) })).toBe(true);
    expect(report({ advice: "a".repeat(MAX_DIAGNOSIS_ADVICE_CHARS + 1) })).toBe(false);
    expect(report({ cause: "" })).toBe(false);
    expect(report({ evidence: "" })).toBe(false);
    expect(report({ advice: "" })).toBe(false);
  });

  it("cannot be put by a log where no step failed, nor answered where none was asked", () => {
    const ready = planned(THEN_RESCUE);
    const started = { type: "DiagnosisStarted", step: 0, feedback: GAVE_UP, route: strongest } as const;
    expect(evolve(ready, started)).toEqual({
      status: "inconsistent",
      event: "DiagnosisStarted",
      previous: "ready",
    });
    const answered = { type: "DiagnosisFailed", step: 0, why: "nothing", usage: NO_USAGE } as const;
    expect(evolve(ready, answered)).toEqual({
      status: "inconsistent",
      event: "DiagnosisFailed",
      previous: "ready",
    });
  });
});

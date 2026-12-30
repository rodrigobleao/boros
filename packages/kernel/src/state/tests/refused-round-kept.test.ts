import { describe, expect, it } from "vitest";
import { evolve } from "../../evolve/evolve.ts";
import { PolicySchema } from "../../policy/policy.ts";
import { TEST_POLICY } from "../../testing/arbitraries.ts";
import {
  REPORT_OF_RUN,
  refusedAtOnce,
  roundKeptBy,
  stoppedOutside,
  verifyingFirstStep,
} from "../../testing/refused-work.ts";
import {
  approved,
  calledInvalid,
  cancel,
  clashed,
  gaveUp,
  movedUnder,
  ONE_STEP,
  outOfReach,
  passed,
  pastLimit,
  plannedAs,
  ran,
  refusedAtOnceBy,
  resume,
  reviewing,
  sealed,
  start,
  stoppedRun,
  told,
} from "../../testing/telling.ts";
import { instantAt, usageAt } from "../../testing/walk.ts";
import { StreamEventSchema } from "../events.ts";

const putOff = { ...REPORT_OF_RUN, outcome: { kind: "postponed", until: instantAt(9), why: "out of quota" } };
const noTurn = {
  ...REPORT_OF_RUN,
  usage: { ...usageAt(1), turns: 0 },
  outcome: { kind: "failed", why: "The session could not start." },
};
const noSetup = {
  ...REPORT_OF_RUN,
  outcome: { kind: "setup_could_not_run", gate: "install", detail: "It printed nothing." },
};
const effectFailed = { type: "ReportEffectFailure", ask: 0, why: "The adapter failed." };

describe("the round that refused the work", () => {
  const ready = told(TEST_POLICY, verifyingFirstStep(), refusedAtOnce).after;
  const round = roundKeptBy(ready);

  it.each([
    { through: "a run that is under way", commands: [start] },
    { through: "a run put off", commands: [start, putOff] },
    { through: "a run without a turn", commands: [start, noTurn] },
    { through: "a setup that could not run", commands: [start, noSetup] },
    { through: "a setup that could not run, and a resume", commands: [start, noSetup, resume] },
    {
      through: "a run stopped stoppedOutside, and a resume",
      commands: [start, stoppedOutside, resume, start],
    },
    { through: "a park and a resume before any run", commands: [cancel, resume] },
  ])("is kept through $through", ({ commands }) => {
    expect(round).toMatchObject({ purpose: "step", gate: "tests" });
    expect(roundKeptBy(told(TEST_POLICY, ready, ...commands).after)).toStrictEqual(round);
  });

  it.each([
    { by: "a run that did the work", commands: [ran] },
    { by: "a run that gave up", commands: [gaveUp] },
    { by: "a run that left only what is out of its reach", commands: [outOfReach] },
    { by: "a run past its time limit", commands: [pastLimit(80)] },
    { by: "a run whose request was called invalid", commands: [calledInvalid("ReportRun")] },
    { by: "a run that nothing came of", commands: [effectFailed] },
    { by: "a run that was told to stop", commands: [cancel, stoppedRun] },
    { by: "a run cut short, and a resume", commands: [cancel, stoppedRun, resume] },
  ])("is forgotten after $by, and a fault outside then names no gate", ({ commands }) => {
    expect(roundKeptBy(told(TEST_POLICY, ready, start, ...commands).after)).toBeUndefined();
  });

  it("is forgotten when the next try starts clean", () => {
    const limits = PolicySchema.parse({
      ...TEST_POLICY,
      maxAttemptsPerStep: 1,
      routes: { ...TEST_POLICY.routes, rescue: { runtime: "claude", model: "strongest" } },
    });
    const { after } = told(limits, verifyingFirstStep(limits), refusedAtOnce);
    expect(after).toMatchObject({ status: "ready", startsClean: true });
    expect(roundKeptBy(after)).toBeUndefined();
  });

  it("is forgotten when the stream is planned again", () => {
    const limits = PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 1, replan: { times: 1 } });
    const replanning = told(limits, verifyingFirstStep(limits), refusedAtOnce).after;
    expect(roundKeptBy(replanning)).toMatchObject({ gate: "tests" });
    const again = told(limits, replanning, plannedAs(ONE_STEP)).after;
    expect(again).toMatchObject({ status: "ready" });
    expect(roundKeptBy(again)).toBeUndefined();
  });

  it("is forgotten when the step is sealed", () => {
    const next = told(TEST_POLICY, ready, start, ran, passed, sealed).after;
    expect(next).toMatchObject({ status: "ready", step: 1 });
    expect(roundKeptBy(next)).toBeUndefined();
  });

  it("is forgotten when a clash with the trunk is what comes next, also after the park of an older log", () => {
    const [rebase, ...refusals] = movedUnder(TEST_POLICY, false);
    const judged = told(TEST_POLICY, reviewing(), approved, rebase ?? {}, ...refusals.slice(1)).after;
    const olderLog = [
      { type: "GatesFailed", purpose: "integration", gate: "tests", detail: "1 failed" },
      { type: "StreamParked", reason: "broken_after_rebase", detail: "The gate tests refused it." },
      { type: "StreamResumed" },
    ].map((event) => StreamEventSchema.parse(event));
    const askedAgain = olderLog.reduce(evolve, judged);
    expect(askedAgain).toMatchObject({ status: "reverifying" });
    expect(roundKeptBy(askedAgain)).toMatchObject({ purpose: "integration" });
    const repaired = told(TEST_POLICY, askedAgain, passed, clashed).after;
    expect(repaired).toMatchObject({ status: "ready", feedback: { kind: "conflict" } });
    expect(roundKeptBy(repaired)).toBeUndefined();
  });

  it("is the last one, when more than one refused the work", () => {
    const limits = PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 3 });
    const { after } = told(limits, ready, start, ran, refusedAtOnceBy("types"), start, stoppedOutside);
    expect(roundKeptBy(after)).toMatchObject({ gate: "types", attempt: 2 });
    expect(after).toMatchObject({ outsideCause: { gate: "types" } });
  });

  it("changes nothing of how the stream is taken up", () => {
    const again = told(TEST_POLICY, ready, start, stoppedOutside, resume, start);
    expect(again.events).toMatchObject([{ type: "RunStarted", step: 0, attempt: 2 }]);
  });
});

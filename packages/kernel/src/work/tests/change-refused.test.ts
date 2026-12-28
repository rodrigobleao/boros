import { describe, expect, it } from "vitest";
import { PolicySchema } from "../../policy/policy.ts";
import { TEST_POLICY } from "../../testing/arbitraries.ts";
import {
  approved,
  cancel,
  changed,
  checkingWholeChange,
  effectsOfTurn,
  gaveUp,
  movedUnder,
  passed,
  planned,
  ran,
  refusedForGood,
  rejected,
  resume,
  SEALED,
  saidStop,
  sealed,
  sealedWithChecksNext,
  start,
  TWO_STEPS,
  told,
} from "../../testing/telling.ts";
import { askOf, type Turn } from "../../testing/walk.ts";

const REFUSAL = { gate: "tests", detail: "1 failed" };
const CHANGE_REFUSED = { kind: "change_refused", ...REFUSAL };
const askedOf = (route: object) => ({
  type: "AnalystAskedAtLadderEnd",
  step: 0,
  feedback: CHANGE_REFUSED,
  route,
});
const refusedForCertain = {
  type: "ReportGates",
  ask: 0,
  outcome: { kind: "failed", ...REFUSAL, certain: true },
};
const worldFailed = { type: "ReportEffectFailure", ask: 0, why: "The forge is away." };

const everyRung = PolicySchema.parse({
  ...TEST_POLICY,
  maxAttemptsPerStep: 2,
  routes: {
    ...TEST_POLICY.routes,
    diagnose: { runtime: "claude", model: "reader" },
    rescue: { runtime: "claude", model: "strongest" },
    compete: [{ runtime: "codex" }],
  },
});
const onlyOneAttempt = PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 1 });

const repairedAndRefused = [start, ran, passed, sealedWithChecksNext, refusedForCertain];

function grantedBy({ events }: Turn) {
  return events.find((event) => event.type === "StepRetryGranted");
}

describe("a whole change that its checks refuse", () => {
  it("goes back to the same hands with the next attempt of the last step, told what was refused", () => {
    const inSession = { ...ran, session: "the-last-session" };
    const sealedInSession = [start, inSession, passed, sealedWithChecksNext];
    const checking = told(
      TEST_POLICY,
      planned(TEST_POLICY, TWO_STEPS),
      start,
      ran,
      passed,
      sealed,
      ...sealedInSession,
    ).after;
    const turn = told(TEST_POLICY, checking, ...refusedForGood);
    expect(turn.events).toEqual([
      { type: "GatesFailed", purpose: "change", ...REFUSAL },
      {
        type: "StepRetryGranted",
        step: 1,
        attempt: 2,
        feedback: CHANGE_REFUSED,
        rescue: false,
        clean: false,
        newSession: false,
      },
    ]);
    expect(turn.after).toMatchObject({ status: "ready", step: 1, attempt: 2, feedback: CHANGE_REFUSED });
    expect(turn.after).not.toHaveProperty("head");
    expect(effectsOfTurn(told(TEST_POLICY, turn.after, start))).toMatchObject([
      {
        kind: "ExecuteRun",
        step: 1,
        attempt: 2,
        continues: { interrupted: false, feedback: CHANGE_REFUSED, session: "the-last-session" },
      },
    ]);
  });

  it("tells the next run which steps wrote what was refused, when the report names them", () => {
    const written = { ...REFUSAL, writtenBySteps: [0, 1] };
    const refused = { ...refusedForCertain, outcome: { kind: "failed", ...written, certain: true } };
    const whole = told(TEST_POLICY, checkingWholeChange(TEST_POLICY, TWO_STEPS), refused);
    const kindOfWhole = { kind: "change_refused", ...written };
    expect(whole.events[0]).toStrictEqual({ type: "GatesFailed", purpose: "change", ...written });
    expect(grantedBy(whole)?.feedback).toStrictEqual(kindOfWhole);
    expect(whole.after).toMatchObject({ status: "ready", feedback: kindOfWhole });
    expect(effectsOfTurn(told(TEST_POLICY, whole.after, start))).toMatchObject([
      { kind: "ExecuteRun", continues: { feedback: kindOfWhole } },
    ]);

    const [rebased] = movedUnder(TEST_POLICY, false);
    if (rebased === undefined) throw new Error("The trunk did not move.");
    const integrating = [passed, changed(), approved, rebased];
    const onTop = told(TEST_POLICY, checkingWholeChange(TEST_POLICY, TWO_STEPS), ...integrating, refused);
    expect(onTop.events[0]).toStrictEqual({ type: "GatesFailed", purpose: "integration", ...written });
    expect(grantedBy(onTop)?.feedback).toStrictEqual({ kind: "broken_after_rebase", ...written });
  });

  it("keeps the steps with what was refused when the stream is parked for it", () => {
    const written = { ...REFUSAL, writtenBySteps: [0] };
    const refused = { ...refusedForCertain, outcome: { kind: "failed", ...written, certain: true } };
    const parked = told(onlyOneAttempt, checkingWholeChange(onlyOneAttempt), refused, saidStop, resume);
    expect(parked.after).toMatchObject({
      status: "ready",
      feedback: { kind: "change_refused", ...written },
    });
  });

  it("says nothing of steps when the report names none", () => {
    const turn = told(TEST_POLICY, checkingWholeChange(), refusedForCertain);
    expect(turn.events[0]).toStrictEqual({ type: "GatesFailed", purpose: "change", ...REFUSAL });
    expect(grantedBy(turn)?.feedback).toStrictEqual(CHANGE_REFUSED);
    const stopped = told(onlyOneAttempt, checkingWholeChange(onlyOneAttempt), refusedForCertain, saidStop);
    const takenUp = told(onlyOneAttempt, stopped.after, resume);
    expect(takenUp.after).toMatchObject({ status: "ready", feedback: CHANGE_REFUSED });
    expect(takenUp.after).not.toHaveProperty("feedback.writtenBySteps");
  });

  it("keeps the rounds of review that it had", () => {
    const answered = [passed, changed(), rejected, start, ran, passed, sealedWithChecksNext];
    const turn = told(TEST_POLICY, checkingWholeChange(), ...answered, refusedForCertain);
    expect(turn.after).toMatchObject({ status: "ready", feedback: CHANGE_REFUSED, reviewRound: 1 });
  });

  it("counts at once when the refusal is certain", () => {
    const turn = told(TEST_POLICY, checkingWholeChange(), refusedForCertain);
    expect(turn.events[0]).toEqual({ type: "GatesFailed", purpose: "change", ...REFUSAL });
  });

  it("climbs from the same hands to the rescue, which goes on from the commit, and then its analyst is asked", () => {
    const second = told(everyRung, checkingWholeChange(everyRung), refusedForCertain);
    expect(grantedBy(second)).toMatchObject({ attempt: 2, rescue: false, clean: false });
    const rescue = told(everyRung, second.after, ...repairedAndRefused);
    expect(grantedBy(rescue)).toMatchObject({
      attempt: 3,
      rescue: true,
      clean: false,
      newSession: true,
      feedback: CHANGE_REFUSED,
    });
    const last = told(everyRung, rescue.after, ...repairedAndRefused);
    expect(last.events).toEqual([
      { type: "GatesFailed", purpose: "change", ...REFUSAL },
      askedOf({ runtime: "claude", model: "reader" }),
    ]);
  });

  it("starts no attempts over when it was sealed again: its ladder ends though every run passes the gates here", () => {
    const limits = PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 3 });
    const second = told(limits, checkingWholeChange(limits), refusedForCertain);
    const third = told(limits, second.after, ...repairedAndRefused);
    expect([grantedBy(second)?.attempt, grantedBy(third)?.attempt]).toEqual([2, 3]);
    expect(told(limits, third.after, ...repairedAndRefused).events).toContainEqual(
      askedOf({ runtime: "scripted" }),
    );
  });

  it("is done again with what was found when it is taken up after it was parked for that", () => {
    const parked = told(onlyOneAttempt, checkingWholeChange(onlyOneAttempt), refusedForCertain, saidStop);
    expect(parked.after).toMatchObject({
      status: "parked",
      reason: "attempts_exhausted",
      detail: saidStop.outcome.why,
      at: { status: "checking", head: SEALED, feedback: CHANGE_REFUSED },
    });
    for (const stopped of [parked.after, told(onlyOneAttempt, parked.after, cancel).after]) {
      const turn = told(onlyOneAttempt, stopped, resume);
      expect(turn.events).toEqual([{ type: "StreamResumed" }]);
      expect(turn.after).toMatchObject({
        status: "ready",
        attempt: 1,
        feedback: CHANGE_REFUSED,
        interrupted: false,
        allSealed: true,
      });
      expect(effectsOfTurn(turn)).toEqual([]);
    }
  });

  it("is asked about again, and not done again, when it was parked for a fault of the world", () => {
    const checking = checkingWholeChange();
    const parked = told(TEST_POLICY, checking, worldFailed);
    expect(parked.after).toMatchObject({ status: "parked", reason: "effect_failed", at: checking });
    const turn = told(TEST_POLICY, parked.after, resume);
    expect(turn.after).toEqual({ ...checking, ask: askOf(checking) + 1 });
    expect(effectsOfTurn(turn)).toMatchObject([{ kind: "AwaitChecks", purpose: "change" }]);
  });

  it("is parked for a run that gives up on it once its analyst says stop, as any committed change", () => {
    const stopped = told(onlyOneAttempt, checkingWholeChange(onlyOneAttempt), refusedForCertain, saidStop);
    const back = told(onlyOneAttempt, stopped.after, resume);
    const asked = told(onlyOneAttempt, back.after, start, gaveUp).after;
    expect(asked).toMatchObject({ status: "analyzing", failure: { kind: "run_failed" }, allSealed: true });
    expect(told(onlyOneAttempt, asked, saidStop).after).toMatchObject({
      status: "parked",
      reason: "attempts_exhausted",
    });
  });
});

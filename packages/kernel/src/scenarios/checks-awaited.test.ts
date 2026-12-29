import { describe, expect, it } from "vitest";
import { decide } from "../decide/decide.ts";
import { evolve } from "../evolve/evolve.ts";
import { ABSENT, isInFlight, wantsPlace } from "../state/state.ts";
import { TEST_POLICY } from "../testing/arbitraries.ts";
import {
  addressed,
  approved,
  cancel,
  effectsOfTurn,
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
import { apply, askOf, commitNumber, instantAt } from "../testing/walk.ts";

const REFUSAL = { gate: "tests", detail: "1 failed" };

const NOW = instantAt(0);

/** A round of the gates of a step, and one of a stream that was rebased, each at its start. */
const rounds = [
  {
    purpose: "step",
    judged: told(TEST_POLICY, planned(TEST_POLICY, ONE_STEP), start, ran).after,
    status: "verifying",
    passedAs: "sealing",
    next: "SealStep",
  },
  {
    purpose: "integration",
    judged: told(TEST_POLICY, reviewing(), approved, rebasedAs(commitNumber(9))).after,
    status: "reverifying",
    passedAs: "integrating",
    next: "Integrate",
  },
] as const;

describe.each(rounds)("a round of gates for the $purpose", ({ purpose, judged, status, passedAs, next }) => {
  const waiting = told(TEST_POLICY, judged, passedHere);

  it("goes on to the checks at the remote once the gates of this machine passed, in the same status", () => {
    expect(judged).toMatchObject({ status, awaits: "gates" });
    expect(waiting.events).toEqual([{ type: "ChecksAwaited", purpose }]);
    expect(waiting.after).toEqual({ ...judged, awaits: "checks", ask: askOf(judged) + 1 });
    expect(effectsOfTurn(waiting)).toEqual([{ kind: "AwaitChecks", purpose, ask: askOf(judged) + 1 }]);
  });

  it("holds a place while the gates of this machine run, and none while only the checks are left, though in flight", () => {
    expect([isInFlight(judged), wantsPlace(judged, NOW)]).toEqual([true, true]);
    expect([isInFlight(waiting.after), wantsPlace(waiting.after, NOW)]).toEqual([true, false]);
  });

  it("no longer hears the gates of this machine once it waits for the checks, however they answered", () => {
    const stale = { ok: false, refusal: { reason: "stale_report", status } };
    for (const late of [passedHere, passed, refusedByGate]) {
      expect(decide(waiting.after, addressed(judged, late), TEST_POLICY)).toEqual(stale);
    }
    expect(decide(waiting.after, addressed(waiting.after, passedHere), TEST_POLICY)).toEqual(stale);
  });

  it("ends as it does today when the checks pass", () => {
    const turn = told(TEST_POLICY, waiting.after, passed);
    expect(turn.events).toEqual([{ type: "GatesPassed", purpose }]);
    expect(turn.after.status).toBe(passedAs);
    expect(turn.after).not.toHaveProperty("awaits");
    expect(effectsOfTurn(turn)).toMatchObject([{ kind: next }]);
  });

  it("starts over at the gates of this machine when the checks refuse and are asked again", () => {
    const turn = told(TEST_POLICY, waiting.after, refusedByGate);
    expect(turn.events).toEqual([{ type: "GatesAskedAgain", purpose, ...REFUSAL }]);
    expect(turn.after).toMatchObject({ status, awaits: "gates", doubts: [REFUSAL] });
    expect(wantsPlace(turn.after, NOW)).toBe(true);
    expect(effectsOfTurn(turn)).toEqual([{ kind: "RunGates", purpose, ask: askOf(waiting.after) + 1 }]);
  });

  it("goes on to the ladder when the checks refuse the work again", () => {
    const again = told(TEST_POLICY, waiting.after, refusedByGate, passedHere, refusedByGate);
    const kind = purpose === "step" ? "gate_failed" : "broken_after_rebase";
    const feedback = { kind, ...REFUSAL };
    expect(again.events).toEqual([
      { type: "GatesFailed", purpose, ...REFUSAL },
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
    expect(again.after).toMatchObject({ status: "ready", attempt: 2, feedback });
    expect(again.after).not.toHaveProperty("awaits");
  });

  it("asks for the checks alone when the stream is taken up again after it was stopped while it waited for them", () => {
    const adapterFailed = { type: "ReportEffectFailure", ask: 0, why: "The forge is away." };
    for (const stop of [cancel, adapterFailed]) {
      const stopped = told(TEST_POLICY, waiting.after, stop);
      expect(stopped.after).toMatchObject({ status: "parked", at: { status, awaits: "checks" } });
      const turn = told(TEST_POLICY, stopped.after, resume);
      expect(turn.after).toMatchObject({ status, awaits: "checks", ask: askOf(waiting.after) + 1 });
      expect(effectsOfTurn(turn)).toEqual([{ kind: "AwaitChecks", purpose, ask: askOf(waiting.after) + 1 }]);
    }
  });

  it("asks for the whole round when the stream is taken up again after it was stopped before that", () => {
    const turn = told(TEST_POLICY, judged, cancel, resume);
    expect(effectsOfTurn(turn)).toEqual([{ kind: "RunGates", purpose, ask: askOf(judged) + 1 }]);
  });

  it("starts at the gates of this machine again for the work of the next run", () => {
    const retried = told(TEST_POLICY, waiting.after, ...refusedForGood, start, ran);
    expect(retried.after).toMatchObject({ status: "verifying", awaits: "gates", doubts: [] });
  });
});

describe("the word that the gates of this machine passed", () => {
  it("is refused as stale by a stream that waits for something else, and changes nothing of it", () => {
    const running = told(TEST_POLICY, planned(), start).after;
    expect(decide(running, addressed(running, passedHere), TEST_POLICY)).toEqual({
      ok: false,
      refusal: { reason: "stale_report", status: "running" },
    });
    expect(apply(running, addressed(running, passedHere), TEST_POLICY).after).toEqual(running);
  });

  it("makes a log inconsistent where no round of that purpose is under way", () => {
    const [step, rebased] = rounds;
    const wrong = [
      { state: step.judged, purpose: "integration" },
      { state: rebased.judged, purpose: "step" },
      { state: ABSENT, purpose: "step" },
    ] as const;
    for (const { state, purpose } of wrong) {
      expect(evolve(state, { type: "ChecksAwaited", purpose })).toEqual({
        status: "inconsistent",
        event: "ChecksAwaited",
        previous: state.status,
      });
    }
  });
});

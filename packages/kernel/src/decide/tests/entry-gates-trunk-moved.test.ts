import { describe, expect, it } from "vitest";
import { PolicySchema } from "../../policy/policy.ts";
import { isRefusalThereClashWithTrunk } from "../../retry/resume.ts";
import { TEST_POLICY } from "../../testing/arbitraries.ts";
import { LADDER_ENDS } from "../../testing/ladder-end.ts";
import {
  addressed,
  approved,
  cancel,
  changed,
  effectsOfTurn,
  gatesNext,
  noAnalysis,
  passed,
  ran,
  refusedAtOnceBy,
  refusedByGate,
  resume,
  reviewing,
  saidGoOnAnew,
  saidStop,
  sealed,
  start,
  tellUpToEntryGates,
  told,
} from "../../testing/telling.ts";
import { askOf, commitNumber } from "../../testing/walk.ts";
import { decide } from "../decide.ts";

const HEAD = commitNumber(8);
const ONTO = commitNumber(7);
const CLASHING = { count: 1, paths: ["src/a.ts"] };
const CONFLICT = { kind: "conflict", clashing: CLASHING };
const rebased = { type: "ReportIntegration", ask: 0, outcome: { kind: "rebased", head: HEAD, onto: ONTO } };
const clashed = { type: "ReportIntegration", ask: 0, outcome: CONFLICT };
const merged = { type: "ReportIntegration", ask: 0, outcome: { kind: "merged", commit: HEAD } };
const trying = (times: number) => PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: times });

describe("a trunk that moved before the last gates started", () => {
  it("sends the stream through the gates of this machine again with the new head, and spends no attempt", () => {
    const proving = told(TEST_POLICY, tellUpToEntryGates(), refusedByGate).after;
    expect(proving).toMatchObject({ status: "proving", attempt: 1, doubts: [{ gate: "tests" }] });
    const turn = told(TEST_POLICY, proving, rebased);
    expect(turn.events).toStrictEqual([{ type: "StreamRebased", head: HEAD, onto: ONTO }]);
    const ask = askOf(proving) + 1;
    expect(turn.after).toMatchObject({
      status: "reverifying",
      head: HEAD,
      awaits: "gates",
      doubts: [],
      attempt: 1,
      ask,
    });
    expect(effectsOfTurn(turn)).toEqual([{ kind: "RunGates", purpose: "integration", ask }]);
    expect(told(TEST_POLICY, turn.after, passed, gatesNext).after).toMatchObject({
      status: "proving",
      head: HEAD,
    });
  });

  it("is never answered as an entry, which only an integration may be", () => {
    const proving = tellUpToEntryGates();
    const decision = decide(proving, addressed(proving, merged), TEST_POLICY);
    expect(decision).toMatchObject({ ok: false, refusal: { reason: "stale_report", status: "proving" } });
  });

  it("says nothing to a stream that was cancelled meanwhile", () => {
    const proving = tellUpToEntryGates();
    const parked = told(TEST_POLICY, proving, cancel).after;
    const late = addressed(proving, rebased);
    expect(decide(parked, late, TEST_POLICY)).toMatchObject({ ok: false });
  });
});

describe("a clash with the trunk that is found before the last gates started", () => {
  it("goes back to a run as the one found while the trunk takes the stream does", () => {
    const integrating = told(TEST_POLICY, reviewing(), approved).after;
    const fromTrunk = told(TEST_POLICY, integrating, clashed);
    const beforeGates = told(TEST_POLICY, tellUpToEntryGates(), clashed);
    expect(beforeGates.events).toMatchObject([
      { type: "StepRetryGranted", step: 0, attempt: 2, feedback: CONFLICT, clean: false },
    ]);
    expect(beforeGates.events).toStrictEqual(fromTrunk.events);
    expect(beforeGates.after).toMatchObject({ status: "ready", reviewRound: 0, feedback: CONFLICT });
    expect(beforeGates.after).toEqual({ ...fromTrunk.after, ask: askOf(beforeGates.after) });
  });

  it("asks the analyst when no try is left, and parks the stream in the words of a clash without its answer", () => {
    const asked = told(trying(1), tellUpToEntryGates(trying(1)), clashed);
    expect(asked.events).toMatchObject([{ type: "AnalystAskedAtLadderEnd", step: 0, feedback: CONFLICT }]);
    expect(told(trying(1), asked.after, noAnalysis).after).toMatchObject({
      status: "parked",
      reason: "attempts_exhausted",
      detail: "The stream changes the same lines as a commit that entered the trunk first.",
    });
  });

  it("is told apart from every other refusal that ends the tries of a stream, by where the stream stopped", () => {
    const refusedByLastGates = told(trying(1), tellUpToEntryGates(trying(1)), refusedAtOnceBy("tests"));
    const clashedBeforeThem = told(trying(1), tellUpToEntryGates(trying(1)), clashed);
    const stops = [refusedByLastGates, clashedBeforeThem].map(({ after }) => {
      const parked = told(trying(1), after, saidStop).after;
      if (parked.status !== "parked") throw new Error(`The stream is ${parked.status}.`);
      return parked.at;
    });
    expect(stops.map(isRefusalThereClashWithTrunk)).toEqual([false, true]);
    const byPlace = Object.entries(LADDER_ENDS).map(([place, { parkedToday }]) => [
      place,
      isRefusalThereClashWithTrunk(parkedToday.at),
    ]);
    expect(Object.fromEntries(byPlace)).toEqual({
      running: false,
      verifying: false,
      checking: false,
      integrating: true,
      diagnosing: false,
      replanning: false,
    });
  });

  it("is told of the clash, and not of an older refusal, once it is taken up again", () => {
    const limits = trying(2);
    const written = [start, ran, passed, sealed, changed(), approved, gatesNext];
    const repaired = told(limits, tellUpToEntryGates(limits), refusedAtOnceBy("tests"), ...written).after;
    expect(repaired).toMatchObject({ status: "proving", feedback: { kind: "change_refused" } });
    const asked = told(limits, repaired, clashed).after;
    expect(asked).toMatchObject({ status: "analyzing", question: "ladder_end" });
    const parked = told(limits, asked, saidStop).after;
    expect(parked).toMatchObject({ status: "parked", at: { status: "proving" } });
    for (const goneOn of [told(limits, parked, resume).after, told(limits, asked, saidGoOnAnew).after]) {
      expect(goneOn).toMatchObject({ status: "ready", attempt: 1, interrupted: false });
      expect("feedback" in goneOn && goneOn.feedback).toStrictEqual({ kind: "conflict" });
    }
  });
});

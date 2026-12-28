import { InstantSchema, MAX_SUMMARY_CHARS, MS_PER_DAY, NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { TEST_PROJECT } from "../../testing/fakes.ts";
import { failed, historyOfBodies, parked, planned, refused } from "../../testing/stored.ts";
import { evidenceOf } from "../evidence.ts";

const NOW = InstantSchema.parse(30 * MS_PER_DAY + 5_000);
const SINCE = 23 * MS_PER_DAY;
const route = { runtime: "fake" };
const WHY = "The shop keeps no price to export.";
const TOLD_AGAIN = "again: a run ended without its work: It gave up. » 1 time in 1 stream";
const TOLD_AS_STOPPED = `parked: books, attempts_exhausted » 1 time. The last time: ${WHY}`;

const gaveUp = { kind: "run_failed", why: failed.why };
const askedAfter = (feedback: object) => ({ type: "AnalystAskedAtLadderEnd", step: 0, feedback, route });
const saidStop = { type: "AnalystSaidStopAtLadderEnd", why: WHY, usage: NO_USAGE };
const saidGoOn = { type: "AnalystSaidGoOnAtLadderEnd", why: "One line is left.", usage: NO_USAGE };
const stopped = [saidStop, parked(WHY)];
const otherWords = { ...failed, why: "It does not build." };

function factsOfBooks(kind: string, bodies: readonly unknown[], firstAt = SINCE) {
  const history = historyOfBodies(
    "books",
    bodies.map((body, index) => [firstAt + index, body] as const),
  );
  return evidenceOf(TEST_PROJECT.id, [history], NOW).facts.filter((fact) => fact.startsWith(`${kind}: `));
}

describe("a run of a stream that its analyst stopped at the end of the ladder", () => {
  it.each([
    ["gave up", failed, gaveUp],
    [
      "passed its time limit",
      { ...failed, type: "RunPastLimit", timeWentTo: "model" },
      { kind: "past_limit", why: failed.why, timeWentTo: "model" },
    ],
  ])("is told once, by the park, when it %s and the ladder ended on its words", (_how, run, feedback) => {
    const bodies = [planned(), run, askedAfter(feedback), ...stopped];
    expect(factsOfBooks("again", bodies)).toEqual([]);
    expect(factsOfBooks("parked", bodies)).toEqual([TOLD_AS_STOPPED]);
  });

  it("is told once also when the ladder ended on a new plan that did not come, however long its words are", () => {
    const why = "w".repeat(MAX_SUMMARY_CHARS);
    const feedback = { kind: "run_failed", why };
    const replanning = { type: "ReplanningStarted", step: 0, feedback, route };
    const noPlan = { type: "ReplanningFailed", why: "The planner crashed.", usage: NO_USAGE };
    const bodies = [planned(), { ...failed, why }, replanning, noPlan, askedAfter(feedback), ...stopped];
    expect(factsOfBooks("again", bodies)).toEqual([]);
    expect(factsOfBooks("parked", bodies)).toEqual([TOLD_AS_STOPPED]);
  });

  it("is still told when it said other words than the run that the ladder ended on", () => {
    expect(factsOfBooks("again", [planned(), failed, otherWords, askedAfter(gaveUp), ...stopped])).toEqual([
      "again: a run ended without its work: It does not build. » 1 time in 1 stream",
    ]);
  });

  it("is still told when the ladder ended on the refusal of a gate, which is told by its name", () => {
    const refusal = { kind: "gate_failed", gate: "tests", detail: "no" };
    const bodies = [planned(), failed, refused("tests"), askedAfter(refusal), ...stopped];
    expect(factsOfBooks("again", bodies)).toEqual([TOLD_AGAIN]);
    expect(factsOfBooks("gate", bodies)).toEqual([
      "gate: tests » refused work 1 time in 1 stream. The last time: no",
    ]);
    expect(factsOfBooks("parked", bodies)).toEqual([TOLD_AS_STOPPED]);
  });

  it("is told once by the park when no analyst could be had, in the words of the run", () => {
    const noAnswer = { type: "AnalystFailed", why: "It crashed.", usage: NO_USAGE };
    const bodies = [planned(), failed, askedAfter(gaveUp), noAnswer, parked(failed.why)];
    expect(factsOfBooks("again", bodies)).toEqual([]);
    expect(factsOfBooks("parked", bodies)).toEqual([
      "parked: books, attempts_exhausted » 1 time. The last time: It gave up.",
    ]);
  });

  it("is told when the stream was cancelled while its analyst read it, since that park tells another cause", () => {
    const bodies = [planned(), failed, askedAfter(gaveUp), parked("Dropped.", "cancelled")];
    expect(factsOfBooks("again", bodies)).toEqual([TOLD_AGAIN]);
  });

  it("is told when the analyst let the step go on after it, and the park tells only the run that the next ladder ended on", () => {
    const nextLadder = [otherWords, askedAfter({ kind: "run_failed", why: otherWords.why })];
    const bodies = [planned(), failed, askedAfter(gaveUp), saidGoOn, ...nextLadder, ...stopped];
    expect(factsOfBooks("again", bodies)).toEqual([TOLD_AGAIN]);
    expect(factsOfBooks("parked", bodies)).toEqual([TOLD_AS_STOPPED]);
  });

  it("is told by nothing when it and the question are from before the days that are told, and the park still is", () => {
    const bodies = [planned(), failed, askedAfter(gaveUp), ...stopped];
    expect(factsOfBooks("again", bodies, SINCE - 3)).toEqual([]);
    expect(factsOfBooks("parked", bodies, SINCE - 3)).toEqual([TOLD_AS_STOPPED]);
  });
});

describe("the ladder that a stream climbed, once its analyst was asked at its end", () => {
  const diagnosing = { type: "DiagnosisStarted", step: 0, feedback: gaveUp, route };
  const diagnosed = { cause: "A typo.", evidence: "Line 1.", advice: "Mend it." };
  const answered = { type: "StepDiagnosed", step: 0, ...diagnosed, usage: NO_USAGE };
  const replanning = { type: "ReplanningStarted", step: 0, feedback: gaveUp, route };
  const noPlan = { type: "ReplanningFailed", why: "The planner crashed.", usage: NO_USAGE };
  const run = [{ type: "RunStarted", step: 0, attempt: 1, route }, failed];
  const climbed = [planned(), ...run, diagnosing, answered, replanning, noPlan, askedAfter(gaveUp)];
  const RUNGS = "ladder: books » was diagnosed: A typo, then planned again, with no plan back, and is";

  it("is told as it was, with where the stream is now, while the analyst is asked and after each answer", () => {
    const byAnalyst = {
      ...replanning,
      feedback: { kind: "asked_by_analyst", why: WHY, ladderEndedOn: gaveUp },
    };
    const saidReplan = { type: "AnalystSaidReplan", why: WHY, usage: NO_USAGE };
    const newSteps = [{ title: "Add both", instructions: "Create both." }];
    const cameBack = {
      type: "StreamReplanned",
      step: 0,
      steps: newSteps,
      assumptions: [],
      usage: NO_USAGE,
    };
    expect(factsOfBooks("ladder", climbed)).toEqual([`${RUNGS} analyzing`]);
    expect(factsOfBooks("ladder", [...climbed, saidGoOn])).toEqual([`${RUNGS} ready`]);
    expect(factsOfBooks("ladder", [...climbed, ...stopped])).toEqual([`${RUNGS} parked, attempts_exhausted`]);
    expect(factsOfBooks("ladder", [...climbed, saidReplan, byAnalyst, cameBack])).toEqual([`${RUNGS} ready`]);
  });

  it("is not told of a stream that reached no rung above its own attempts, whatever its analyst answered", () => {
    const bodies = [planned(), ...run, askedAfter(gaveUp)];
    expect(factsOfBooks("ladder", bodies)).toEqual([]);
    expect(factsOfBooks("ladder", [...bodies, saidGoOn])).toEqual([]);
    expect(factsOfBooks("ladder", [...bodies, ...stopped])).toEqual([]);
  });
});

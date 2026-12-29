import { describe, expect, it } from "vitest";
import { evolve } from "../../evolve/evolve.ts";
import type { ParkReason } from "../../plan/plan.ts";
import { AttemptsExhaustedFailureSchema, type StepFailure } from "../../plan/run.ts";
import { StreamEventSchema } from "../../state/events.ts";
import { ABSENT, type StreamState, wantsPlace } from "../../state/state.ts";
import {
  atSecondStep,
  clashedIn,
  DIAGNOSER_ROUTE,
  LADDER_ENDS,
  LADDER_LIMITS,
  ladderEndAfter,
  movementOf,
  PLANNER_OF_LADDER,
  policyOfLadder,
  roundRefusedOn,
  WRITER_ROUTE,
} from "../../testing/ladder-end.ts";
import { RULE } from "../../testing/naming-parts.ts";
import { changed, NAMED_CHANGES, passed, planned, ran, sealed, start, told } from "../../testing/telling.ts";
import { apply, askOf, instantAt } from "../../testing/walk.ts";
import { askAnalystOrParkStream } from "../ladder.ts";

const GAVE_UP: StepFailure = { kind: "run_failed", why: "it does not build" };
const REFUSED: StepFailure = { kind: "gate_failed", gate: "tests", detail: "src/a.ts:1 is wrong" };
const CHANGE_REFUSED: StepFailure = { kind: "change_refused", gate: "lint", detail: "src/b.ts:2 is wrong" };
const CLASHED: StepFailure = { kind: "conflict", clashing: { count: 1, paths: ["src/c.ts"] } };

describe("an analyst that is asked because a step used every rung of the ladder", () => {
  it.each([
    ["running", LADDER_ENDS.running, GAVE_UP, PLANNER_OF_LADDER],
    ["verifying", LADDER_ENDS.verifying, REFUSED, PLANNER_OF_LADDER],
    ["checking", LADDER_ENDS.checking, CHANGE_REFUSED, PLANNER_OF_LADDER],
    ["integrating", LADDER_ENDS.integrating, CLASHED, PLANNER_OF_LADDER],
    ["diagnosing", LADDER_ENDS.diagnosing, GAVE_UP, DIAGNOSER_ROUTE],
    ["replanning", LADDER_ENDS.replanning, REFUSED, PLANNER_OF_LADDER],
  ])(
    "is asked of a stream that is %s, with the step, the failure and its own route",
    (status, end, feedback, route) => {
      const { stood, question, asked } = end;
      expect(stood.status).toBe(status);
      expect(question).toStrictEqual({ type: "AnalystAskedAtLadderEnd", step: 1, feedback, route });
      expect(StreamEventSchema.parse(question)).toStrictEqual(question);
      expect(asked).toMatchObject({
        status: "analyzing",
        question: "ladder_end",
        step: 1,
        ask: askOf(stood) + 1,
        route,
        standsInFor: undefined,
        failure: feedback,
        endedAt: { status },
        failures: 0,
        refused: undefined,
        hold: undefined,
      });
    },
  );

  it("holds a place, and is no question about a forecast", () => {
    const { asked, limits } = LADDER_ENDS.verifying;
    expect(wantsPlace(asked, instantAt(0))).toBe(true);
    expect(asked).not.toHaveProperty("holdOfRun");
    expect(apply(asked, { type: "StartWork" }, limits).events).toEqual([]);
  });

  it.each([
    ["the route of the diagnosis", {}, DIAGNOSER_ROUTE],
    ["that of the planner when no diagnosis is named", { diagnose: undefined }, PLANNER_OF_LADDER],
    ["that of the writer when neither is named", { diagnose: undefined, plan: undefined }, WRITER_ROUTE],
  ])("goes to %s, never to the one used while that is held", (_what, without, route) => {
    const whileHeld = { runtime: "other" };
    const limits = policyOfLadder(
      {},
      {
        implement: { ...WRITER_ROUTE, whileHeld },
        plan: { ...PLANNER_OF_LADDER, whileHeld },
        diagnose: { ...DIAGNOSER_ROUTE, whileHeld },
        ...without,
      },
    );
    expect(
      askAnalystOrParkStream({ step: 3, partOfBoros: RULE }, limits, { kind: "run_failed", why: "no" }, "no"),
    ).toStrictEqual({
      type: "AnalystAskedAtLadderEnd",
      step: 3,
      feedback: { kind: "run_failed", why: "no" },
      route,
    });
  });

  const inReview = told(LADDER_LIMITS, atSecondStep(LADDER_LIMITS), start, ran, passed, sealed);
  const others: [string, StreamState][] = [
    ["absent", ABSENT],
    ["queued", apply(ABSENT, { type: "OpenStream", intent: "a request" }, LADDER_LIMITS).after],
    ["ready", planned(LADDER_LIMITS)],
    ["sealing", told(LADDER_LIMITS, planned(LADDER_LIMITS), start, ran, passed).after],
    ["assessing", inReview.after],
    ["reviewing", told(LADDER_LIMITS, inReview.after, changed(NAMED_CHANGES.manifest)).after],
    ["analyzing", LADDER_ENDS.running.asked],
    ["parked", LADDER_ENDS.running.parkedToday],
  ];

  it.each(others)("cannot be put by a log where a ladder does not end: %s", (status, state) => {
    expect(state.status).toBe(status);
    expect(evolve(state, LADDER_ENDS.running.question)).toMatchObject({
      status: "inconsistent",
      event: "AnalystAskedAtLadderEnd",
      previous: status,
    });
  });
});

describe("the failure that a ladder ended on", () => {
  const detail = "1 failed";
  const everyFailure: [ParkReason, StepFailure][] = [
    ["attempts_exhausted", GAVE_UP],
    ["attempts_exhausted", { kind: "past_limit", why: "too long", timeWentTo: "commands" }],
    ["attempts_exhausted", REFUSED],
    ["attempts_exhausted", CLASHED],
    ["attempts_exhausted", CHANGE_REFUSED],
    ["out_of_reach", { kind: "out_of_reach", why: "only the commit message is left" }],
    [
      "review_not_converging",
      { kind: "review_rejected", findings: [{ path: "a.ts", problem: "wrong", evidence: "the test" }] },
    ],
    ["broken_after_rebase", { kind: "broken_after_rebase", gate: "tests", detail }],
  ];

  it.each(everyFailure)(
    "is asked about, and held by the question, when it parks for the attempts, and only then: %s, %o",
    (reason, failure) => {
      const { question } = LADDER_ENDS.running;
      const isAskedAbout = reason === "attempts_exhausted";
      const whereCauseLies =
        reason === "review_not_converging" ? { causeLiesIn: { kind: "boros", part: RULE } } : {};
      const progress = { step: 1, partOfBoros: RULE } as const;
      expect(StreamEventSchema.safeParse({ ...question, feedback: failure }).success).toBe(isAskedAbout);
      expect(askAnalystOrParkStream(progress, LADDER_LIMITS, failure, "why")).toStrictEqual(
        isAskedAbout
          ? { ...question, feedback: failure }
          : { type: "StreamParked", reason, detail: "why", ...whereCauseLies },
      );
      const asked_by_analyst = {
        kind: "asked_by_analyst",
        why: "the step is too large",
        ladderEndedOn: failure,
      };
      const started = { type: "ReplanningStarted", step: 0, feedback: asked_by_analyst, route: WRITER_ROUTE };
      expect(StreamEventSchema.safeParse(started).success).toBe(isAskedAbout);
    },
  );

  it("is one of five", () => {
    const kinds = AttemptsExhaustedFailureSchema.options.map((option) => option.shape.kind.value);
    expect(kinds.sort()).toEqual(["change_refused", "conflict", "gate_failed", "past_limit", "run_failed"]);
  });
});

describe("a clash with the trunk that ends a ladder", () => {
  it("counts as moved once the analyst is asked, as no retry follows it", () => {
    const limits = policyOfLadder();
    const { stood, asked } = ladderEndAfter(
      limits,
      atSecondStep(limits),
      ...roundRefusedOn("src/a.ts:1 is wrong"),
      start,
      ran,
      passed,
      sealed,
      changed(NAMED_CHANGES.text),
      clashedIn("src/b.ts"),
    );
    expect(movementOf(stood).movedSinceAnyAnalyst.refusals).toEqual([]);
    expect(movementOf(asked).movedSinceAnyAnalyst.refusals).toEqual([
      { kind: "clash", step: 1, lines: ["src/b.ts"] },
    ]);
  });

  it.each([
    ["a gate", LADDER_ENDS.verifying],
    ["a run", LADDER_ENDS.running],
  ])("is the only one the question adds: the refusal of %s was counted before", (_who, { stood, asked }) => {
    expect(movementOf(asked)).toEqual(movementOf(stood));
  });
});

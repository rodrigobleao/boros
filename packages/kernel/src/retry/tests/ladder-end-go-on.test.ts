import { describe, expect, it } from "vitest";
import { evolve } from "../../evolve/evolve.ts";
import type { StreamEvent } from "../../state/events.ts";
import type { StreamState } from "../../state/state.ts";
import {
  LADDER_ENDS,
  LADDER_LIMITS,
  ladderEndAfter,
  PLANNER_OF_LADDER,
  roundClashedIn,
  roundRefusedOn,
} from "../../testing/ladder-end.ts";
import {
  effectsOfTurn,
  noAnalysis,
  ONE_STEP,
  planned,
  plannedAs,
  resume,
  saidGoOnAnew,
  saidReplan,
  saidStop,
  told,
} from "../../testing/telling.ts";
import { askOf, usageAt } from "../../testing/walk.ts";

const WHY_NOTHING_MOVED =
  "Nothing moved since the last answer of an analyst that was taken, or since the work was planned when there was none, so the work may not go on as it is planned.";
const WHY_LET_GO_ON_ALREADY =
  "The last answer at the end of the ladder was to go on after this same refusal of the same lines, so the step may not go on after it again.";
const A = "src/a.ts:1 is wrong";
const B = "src/b.ts:2 is wrong";
const C = "src/c.ts:3 is wrong";
const D = "src/d.ts:4 is wrong";

const failedFor = (why: string) => ({ type: "AnalystFailed", why, usage: usageAt(1) });

describe("a go on at the end of the ladder", () => {
  const twoRounds = (first: string, second: string) => [...roundRefusedOn(first), ...roundRefusedOn(second)];
  const atFirstStep = (first: string, second: string) =>
    ladderEndAfter(LADDER_LIMITS, planned(LADDER_LIMITS, ONE_STEP), ...twoRounds(first, second)).asked;
  const endAgain = (state: StreamState, ...rounds: object[]) =>
    ladderEndAfter(LADDER_LIMITS, state, ...rounds).asked;
  const goOn = (asked: StreamState) => told(LADDER_LIMITS, asked, saidGoOnAnew);
  const typesOf = (events: readonly StreamEvent[]) => events.map(({ type }) => type);
  const goneOnAfterB = goOn(atFirstStep(A, B)).after;

  it("is refused when nothing moved, told why, and the analyst is asked again", () => {
    const asked = atFirstStep(A, A);
    const turn = goOn(asked);
    expect(turn.events).toStrictEqual([failedFor(WHY_NOTHING_MOVED)]);
    expect(turn.after).toMatchObject({ status: "analyzing", refused: WHY_NOTHING_MOVED, failures: 1 });
    expect(askOf(turn.after)).toBe(askOf(asked) + 1);
    expect(effectsOfTurn(turn)).toMatchObject([
      { kind: "AnalyzeLadderEnd", refused: WHY_NOTHING_MOVED, goOn: "nothing_moved" },
    ]);
  });

  it.each([
    ["a refusal of other lines", atFirstStep(A, B)],
    ["a step", LADDER_ENDS.running.asked],
    [
      "a clash that ends the ladder",
      endAgain(planned(LADDER_LIMITS, ONE_STEP), ...roundRefusedOn(A), ...roundClashedIn("src/a.ts")),
    ],
  ])("is taken when only this moved: %s", (_what, asked) => {
    expect(typesOf(goOn(asked).events)).toEqual(["AnalystSaidGoOnAtLadderEnd"]);
  });

  it("counts from the last answer that was taken: the same rounds again moved nothing", () => {
    expect(goOn(endAgain(goneOnAfterB, ...twoRounds(A, B))).events).toStrictEqual([
      failedFor(WHY_NOTHING_MOVED),
    ]);
  });

  it("is refused twice in a row for the same refusal of the same lines, though other lines were refused between", () => {
    const asked = endAgain(goneOnAfterB, ...twoRounds(C, B));
    const turn = goOn(asked);
    expect(turn.events).toStrictEqual([failedFor(WHY_LET_GO_ON_ALREADY)]);
    expect(effectsOfTurn(turn)).toMatchObject([
      { kind: "AnalyzeLadderEnd", refused: WHY_LET_GO_ON_ALREADY, goOn: "let_go_on_already" },
    ]);
    expect(told(LADDER_LIMITS, turn.after, saidStop).after.status).toBe("parked");
  });

  it("is refused so for the same files of a clash too", () => {
    const first = endAgain(
      planned(LADDER_LIMITS, ONE_STEP),
      ...roundRefusedOn(A),
      ...roundClashedIn("src/b.ts"),
    );
    const again = endAgain(goOn(first).after, ...roundRefusedOn(C), ...roundClashedIn("src/b.ts"));
    expect(goOn(again).events).toStrictEqual([failedFor(WHY_LET_GO_ON_ALREADY)]);
  });

  it("is taken for another refusal, and then for the first one again", () => {
    const afterC = goOn(endAgain(goneOnAfterB, ...twoRounds(B, C)));
    expect(typesOf(afterC.events)).toEqual(["AnalystSaidGoOnAtLadderEnd"]);
    const afterB = goOn(endAgain(afterC.after, ...twoRounds(D, B)));
    expect(typesOf(afterB.events)).toEqual(["AnalystSaidGoOnAtLadderEnd"]);
  });

  it.each([
    ["a stop, once a person took the stream up", [saidStop, resume]],
    ["a new plan", [saidReplan, plannedAs(ONE_STEP)]],
  ])("is taken for the same refusal when the last answer there was %s", (_what, answers) => {
    const between = told(LADDER_LIMITS, endAgain(goneOnAfterB, ...twoRounds(C, B)), ...answers).after;
    const again = endAgain(between, ...twoRounds(D, B));
    expect(typesOf(goOn(again).events)).toEqual(["AnalystSaidGoOnAtLadderEnd"]);
  });

  it("is still refused for it after an analyst past the forecast answered, which is another question", () => {
    const forecast = { costMicroUsd: 9_000_000, basis: "analyst", streams: 0 } as const;
    const past: StreamEvent[] = [
      { type: "AnalystAsked", spentMicroUsd: 2, forecast, route: PLANNER_OF_LADDER },
      { type: "AnalystSaidGoOn", forecast, why: "It is small.", usage: usageAt(1) },
    ];
    const again = endAgain(past.reduce(evolve, goneOnAfterB), ...twoRounds(C, B));
    expect(goOn(again).events).toStrictEqual([failedFor(WHY_LET_GO_ON_ALREADY)]);
  });

  it("is still refused for it once a person took up the stream that no answer was had for", () => {
    const parked = told(LADDER_LIMITS, endAgain(goneOnAfterB, ...twoRounds(C, B)), noAnalysis, noAnalysis);
    expect(parked.after).toMatchObject({ status: "parked", reason: "attempts_exhausted" });
    const again = endAgain(told(LADDER_LIMITS, parked.after, resume).after, ...twoRounds(D, B));
    expect(goOn(again).events).toStrictEqual([failedFor(WHY_LET_GO_ON_ALREADY)]);
  });
});

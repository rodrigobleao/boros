import { describe, expect, it } from "vitest";
import type { StreamState } from "../../state/state.ts";
import {
  clashedIn,
  DIAGNOSER_ROUTE,
  LADDER_LIMITS,
  PLANNER_OF_LADDER,
  policyOfLadder,
  refusedOn,
} from "../../testing/ladder-end.ts";
import { isGivenEveryRungAnew } from "../../testing/rungs-anew.ts";
import {
  approved,
  changed,
  effectsOfTurn,
  NAMED_CHANGES,
  noAnalysis,
  ONE_STEP,
  outOfReach,
  passed,
  planned,
  ran,
  rebasedAs,
  refusedAtOnceBy,
  rejected,
  resume,
  reviewing,
  saidGoOnAnew,
  saidReplan,
  saidStop,
  sealedWithChecksNext,
  start,
  told,
} from "../../testing/telling.ts";
import { askOf, commitNumber, type Turn, usageAt } from "../../testing/walk.ts";

const LINT = "src/b.ts:2 is wrong";
const OTHER_LINES = "src/z.ts:9 is wrong";
const REFUSED = { kind: "change_refused", gate: "lint", detail: LINT };
const NOTHING_LEFT_TO_PLAN =
  "Every step of the work is done and committed, so nothing is left to plan again.";
const NOTHING_MOVED =
  "Nothing moved since the last answer of an analyst that was taken, or since the work was planned when there was none, so the work may not go on as it is planned.";
const LET_GO_ON_ALREADY =
  "The last answer at the end of the ladder was to go on after this same refusal of the same lines, so the step may not go on after it again.";
const WORDS_OF_REFUSAL = "The gate lint refused the whole change once every step was committed.";
const WORDS_OF_CLASH = "The stream changes the same lines as a commit that entered the trunk first.";

const ONE_TRY = policyOfLadder({ maxAttemptsPerStep: 1 });
const committed = [start, ran, passed, sealedWithChecksNext];
const refusedAsWhole = (detail: string) => [...committed, refusedOn(detail, "lint")];
const clashedAsWhole = (...paths: string[]) => [
  ...committed,
  passed,
  changed(NAMED_CHANGES.text),
  clashedIn(...paths),
];
const ofOneStep = (limits = ONE_TRY) => planned(limits, ONE_STEP);
const typesOf = ({ events }: Turn) => events.map(({ type }) => type);
const failedFor = (why: string) => ({ type: "AnalystFailed", why, usage: usageAt(1) });

const refusedLast = told(ONE_TRY, ofOneStep(), ...refusedAsWhole(LINT));
const clashedLast = told(ONE_TRY, ofOneStep(), ...clashedAsWhole("src/c.ts"));
const BOTH: [string, Turn, object, string][] = [
  ["its checks refused whole", refusedLast, REFUSED, WORDS_OF_REFUSAL],
  ["clashes with the trunk", clashedLast, { kind: "conflict" }, WORDS_OF_CLASH],
];

describe("a committed change with no rung of the ladder left", () => {
  it("has its analyst asked instead of being parked, told the refusal or the clash", () => {
    const question = { type: "AnalystAskedAtLadderEnd", step: 0, route: PLANNER_OF_LADDER };
    expect(refusedLast.events).toStrictEqual([
      { type: "GatesFailed", purpose: "change", gate: "lint", detail: LINT },
      { ...question, feedback: REFUSED },
    ]);
    const clash = { kind: "conflict", clashing: { count: 1, paths: ["src/c.ts"] } };
    expect(clashedLast.events).toStrictEqual([{ ...question, feedback: clash }]);
    for (const [turn, feedback] of [[refusedLast, REFUSED] as const, [clashedLast, clash] as const]) {
      expect(effectsOfTurn(turn)).toMatchObject([
        { kind: "AnalyzeLadderEnd", ask: askOf(turn.after), feedback, goOn: "may_be_answered" },
      ]);
    }
  });

  it.each(BOTH)(
    "that %s has its attempts anew when it may go on, to repair that",
    (_what, turn, feedback) => {
      const goneOn = told(ONE_TRY, turn.after, saidGoOnAnew);
      expect(typesOf(goneOn)).toEqual(["AnalystSaidGoOnAtLadderEnd"]);
      expect(goneOn.after).toMatchObject({ status: "ready", attempt: 1, allSealed: true, feedback });
      expect(effectsOfTurn(told(ONE_TRY, goneOn.after, start))).toMatchObject([
        { kind: "ExecuteRun", step: 0, attempt: 1, continues: { interrupted: false, feedback } },
      ]);
    },
  );

  it.each(BOTH)(
    "that %s is never planned again: its analyst is told so and asked again",
    (_what, { after }) => {
      const turn = told(LADDER_LIMITS, after, saidReplan);
      expect(turn.events).toStrictEqual([failedFor(NOTHING_LEFT_TO_PLAN)]);
      expect(effectsOfTurn(turn)).toMatchObject([
        { kind: "AnalyzeLadderEnd", ask: askOf(after) + 1, refused: NOTHING_LEFT_TO_PLAN },
      ]);
    },
  );

  it.each(BOTH)(
    "that %s is parked with the sentence of its analyst when that says stop, and as today when it gives no answer",
    (_what, { after }, feedback, words) => {
      const stopped = told(ONE_TRY, after, saidStop);
      expect(typesOf(stopped)).toEqual(["AnalystSaidStopAtLadderEnd", "StreamParked"]);
      const parked = { status: "parked", reason: "attempts_exhausted" };
      expect(stopped.after).toMatchObject({ ...parked, detail: saidStop.outcome.why });
      const unanswered = told(LADDER_LIMITS, after, noAnalysis, noAnalysis);
      expect(typesOf(unanswered)).toEqual(["AnalystFailed", "StreamParked"]);
      expect(unanswered.after).toMatchObject({ ...parked, detail: words });
      for (const { after: over } of [stopped, unanswered]) {
        const resumed = told(ONE_TRY, over, resume).after;
        expect(resumed).toMatchObject({ status: "ready", attempt: 1, feedback });
      }
    },
  );
});

describe("a committed change that goes on with a rescue in its ladder", () => {
  it("is given its rescue again, as a go on starts every rung anew", () => {
    const limits = policyOfLadder({ maxAttemptsPerStep: 1 }, { rescue: DIAGNOSER_ROUTE });
    const roundsUntilAsked = [...refusedAsWhole(LINT), ...refusedAsWhole(OTHER_LINES)];
    const rescuesUntilAnew: number[] = [0];
    let state: StreamState = ofOneStep(limits);
    for (const command of [...roundsUntilAsked, saidGoOnAnew, ...roundsUntilAsked]) {
      const turn = told(limits, state, command);
      for (const event of turn.events) {
        if (isGivenEveryRungAnew(turn, event)) rescuesUntilAnew.push(0);
        const isRescue = event.type === "StepRetryGranted" && event.rescue;
        if (isRescue) rescuesUntilAnew.push((rescuesUntilAnew.pop() ?? 0) + 1);
      }
      state = turn.after;
    }
    expect(rescuesUntilAnew).toEqual([1, 1]);
    expect(state).toMatchObject({ status: "analyzing", question: "ladder_end" });
  });
});

describe("a second go on for a committed change", () => {
  const goOn = (state: StreamState, limits = ONE_TRY) => told(limits, state, saidGoOnAnew);
  const endAgain = (state: StreamState, limits: typeof ONE_TRY, ...commands: object[]) => {
    const { after } = told(limits, state, ...commands);
    expect(after).toMatchObject({ status: "analyzing", question: "ladder_end" });
    return after;
  };

  it("is taken for a clash after checks that pass now, and for a clash with other files than the last one", () => {
    const clash = endAgain(goOn(refusedLast.after).after, ONE_TRY, ...clashedAsWhole("src/c.ts"));
    expect(clash).toMatchObject({ movement: { movedSinceAnyAnalyst: { checks: ["lint"] } } });
    const goneOn = goOn(clash);
    expect(typesOf(goneOn)).toEqual(["AnalystSaidGoOnAtLadderEnd"]);
    const ofOtherFiles = endAgain(goneOn.after, ONE_TRY, ...clashedAsWhole("src/d.ts"));
    expect(typesOf(goOn(ofOtherFiles))).toEqual(["AnalystSaidGoOnAtLadderEnd"]);
  });

  it.each([
    ["clash", clashedAsWhole("src/c.ts")],
    ["refusal of the same lines", refusedAsWhole(LINT)],
  ])("is refused for the same %s at once, as nothing moved", (_what, round) => {
    const first = endAgain(ofOneStep(), ONE_TRY, ...round);
    const again = endAgain(goOn(first).after, ONE_TRY, ...round);
    expect(goOn(again, LADDER_LIMITS).events).toStrictEqual([failedFor(NOTHING_MOVED)]);
  });

  it.each([
    ["clash", clashedAsWhole("src/c.ts")],
    ["refusal of the same lines", refusedAsWhole(LINT)],
  ])("is refused for the same %s though other lines were refused between", (_what, round) => {
    const between = refusedAsWhole(OTHER_LINES);
    const first = endAgain(ofOneStep(LADDER_LIMITS), LADDER_LIMITS, ...between, ...round);
    const goneOn = goOn(first, LADDER_LIMITS);
    expect(typesOf(goneOn)).toEqual(["AnalystSaidGoOnAtLadderEnd"]);
    const others = refusedAsWhole("src/y.ts:4 is wrong");
    const again = endAgain(goneOn.after, LADDER_LIMITS, ...others, ...round);
    expect(goOn(again, LADDER_LIMITS).events).toStrictEqual([failedFor(LET_GO_ON_ALREADY)]);
  });
});

describe("a stream that is parked for another reason than its attempts", () => {
  const once = policyOfLadder({ maxAttemptsPerStep: 1, review: { maxRounds: 1 } });
  const secretRead = reviewing(once, NAMED_CHANGES.secret);

  it.each([
    ["broken_after_rebase", reviewing(once), [approved, rebasedAs(commitNumber(8)), refusedAtOnceBy("lint")]],
    ["review_not_converging", reviewing(once), [rejected]],
    ["out_of_reach", ofOneStep(once), [start, outOfReach]],
    ["needs_authorization", secretRead, [approved]],
  ])("is parked at once and asks no analyst: %s", (reason, state, commands) => {
    const turn = told(once, state, ...commands);
    expect(turn.after).toMatchObject({ status: "parked", reason });
    expect(typesOf(turn)).not.toContain("AnalystAskedAtLadderEnd");
  });
});

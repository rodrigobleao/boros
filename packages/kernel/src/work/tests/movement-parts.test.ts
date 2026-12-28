import { describe, expect, it } from "vitest";
import {
  costlyToReview,
  FIRST_STEP,
  foundIn,
  goneOnAfterReviewFound,
  LIMITS_WITH_REVIEW,
  movedIn,
  oneStep,
  problemIn,
  toReview,
  WHY_NOTHING_MOVED,
} from "../../testing/movement.ts";
import { NOTHING_MOVED } from "../../testing/past-forecast.ts";
import {
  approved,
  changed,
  clashed,
  noVerdict,
  passed,
  passedHere,
  plannedAs,
  ran,
  rebasedAs,
  refusedAtOnceBy,
  refusedByGate,
  refusedForGood,
  rejected,
  saidGoOn,
  sealed,
  sealedWithChecksNext,
  start,
  told,
} from "../../testing/telling.ts";

const LIMITS = LIMITS_WITH_REVIEW;
const A = "src/a.ts";
const B = "src/b.ts";

describe("the steps that were sealed", () => {
  it("hold no repair: the last step sealed again is no movement", () => {
    const repaired = told(LIMITS, goneOnAfterReviewFound(A), ...costlyToReview, foundIn(A), start).after;
    expect(movedIn(repaired)).toEqual(NOTHING_MOVED);
    expect(told(LIMITS, repaired, saidGoOn(90_000_000)).events).toMatchObject([
      { type: "AnalystFailed", why: WHY_NOTHING_MOVED },
    ]);
  });

  it("hold a step of a new plan as a new step, also at a place that was sealed before", () => {
    const againstPlan = {
      ...rejected,
      outcome: {
        kind: "rejected",
        findings: [{ ...problemIn(A), evidence: "The rule forbids it.", againstStep: 0 }],
      },
    };
    const newStep = [{ title: "Add it elsewhere", instructions: "Write it there." }];
    const limits = { ...LIMITS, replan: { times: 1 } };
    const again = [plannedAs(newStep), start, ran, passed, sealed];
    const { after } = told(limits, oneStep(), start, ran, passed, sealed, changed(), againstPlan, ...again);
    expect(movedIn(after).steps).toEqual([FIRST_STEP, { step: 0, title: "Add it elsewhere" }]);
  });
});

describe("the findings that were closed", () => {
  const closedAfter = (...reviews: object[]) => {
    const rounds = reviews.flatMap((review) => [start, ran, passed, sealed, changed(), review]);
    const { after } = told(LIMITS, oneStep(), ...rounds);
    return movedIn(after).findings.map(({ path }) => path);
  };

  it.each([
    ["none while the first review is the last", [foundIn(A, B)], []],
    ["none that the next review names again by its path", [foundIn(A), foundIn(A)], []],
    ["one that the next review does not name", [foundIn(A, B), foundIn(B)], [A]],
    ["all that were open once a review passes", [foundIn(A, B), foundIn(B), approved], [A, B]],
    ["none that a review after the next names again", [foundIn(A), foundIn(B), foundIn(A)], [B]],
  ])("are %s", (_what, reviews, expected) => {
    expect(closedAfter(...reviews)).toEqual(expected);
  });

  it("are none by a seal alone, nor by a review that gave no verdict", () => {
    const again = [foundIn(A), start, ran, passed, sealed, changed()];
    const { after } = told(LIMITS, oneStep(), start, ran, passed, sealed, changed(), ...again, noVerdict);
    expect(after.status).toBe("reviewing");
    expect(movedIn(after).findings).toEqual([]);
  });

  it("are told in the words of the last review that named them", () => {
    const reworded = {
      ...rejected,
      outcome: {
        kind: "rejected",
        findings: [{ path: A, problem: "It is still wrong.", evidence: "A test." }],
      },
    };
    const repair = [start, ran, passed, sealed, changed()];
    const { after } = told(
      LIMITS,
      oneStep(),
      ...repair,
      foundIn(A),
      ...repair,
      reworded,
      ...repair,
      approved,
    );
    expect(movedIn(after).findings).toEqual([{ path: A, problem: "It is still wrong." }]);
  });
});

describe("the checks that refused the work and now pass", () => {
  const round = (...answers: object[]) => [start, ran, ...answers];
  const checksAfter = (...commands: object[]) => movedIn(told(LIMITS, oneStep(), ...commands).after).checks;

  it.each([
    ["one once a later round passes", [...round(refusedAtOnceBy("tests")), ...round(passed)], ["tests"]],
    [
      "one of a refusal that was repeated until it counted",
      [...round(...refusedForGood), ...round(passed)],
      ["tests"],
    ],
    ["none whose only refusal did not count", round(refusedByGate, passed), []],
    ["none that still refuses", round(refusedAtOnceBy("tests")), []],
    [
      "each one that refused, in the order of its last refusal",
      [...round(refusedAtOnceBy("types")), ...round(refusedAtOnceBy("tests")), ...round(passed)],
      ["types", "tests"],
    ],
    [
      "one, once, that refused twice in a row",
      [...round(refusedAtOnceBy("tests")), ...round(refusedAtOnceBy("tests")), ...round(passed)],
      ["tests"],
    ],
    [
      "the one of this machine once its gates pass, though a check at the remote refuses after them",
      [...round(refusedAtOnceBy("tests")), ...round(passedHere, refusedAtOnceBy("static"))],
      ["tests"],
    ],
    [
      "none of the remote while only the gates of this machine passed again",
      [...round(passedHere, refusedAtOnceBy("static")), ...round(passedHere)],
      [],
    ],
    [
      "none of the remote after a round that asked the gates of this machine alone",
      [...round(passedHere, refusedAtOnceBy("static")), ...round(passed)],
      [],
    ],
  ])("are %s", (_what, commands, expected) => {
    expect(checksAfter(...commands)).toEqual(expected);
  });

  const mended = [...round(refusedAtOnceBy("tests")), ...round(passed), sealed, changed()];

  it("hold none that refused, passed and refused again, and hold it once it passes after that", () => {
    const refusedAgain = [...mended, foundIn(A), ...round(refusedAtOnceBy("tests"))];
    expect(checksAfter(...mended)).toEqual(["tests"]);
    expect(checksAfter(...refusedAgain)).toEqual([]);
    expect(checksAfter(...refusedAgain, ...round(passed))).toEqual(["tests"]);
  });

  it("hold one that refused the whole change at the remote once the remote passes the repair, and not at its seal", () => {
    const refused = [...round(passed), sealedWithChecksNext, refusedAtOnceBy("static")];
    const repaired = [...refused, ...round(passed), sealedWithChecksNext];
    expect(checksAfter(...refused)).toEqual([]);
    expect(checksAfter(...repaired)).toEqual([]);
    expect(checksAfter(...repaired, passed)).toEqual(["static"]);
  });

  it("hold what was refused, and what passes, on top of a trunk that moved", () => {
    const onTop = [approved, rebasedAs("b".repeat(40))];
    const refusedOnTop = [...toReview, ...onTop, refusedAtOnceBy("static")];
    expect(checksAfter(...refusedOnTop)).toEqual([]);
    const again = [...round(passedHere), passed, sealed, changed(), ...onTop];
    expect(checksAfter(...mended, ...onTop, refusedAtOnceBy("tests"))).toEqual([]);
    expect(checksAfter(...refusedOnTop, ...again)).toEqual(["static"]);
    const refusedByRemote = [...toReview, ...onTop, passedHere, refusedAtOnceBy("static")];
    expect(checksAfter(...refusedByRemote, ...round(passedHere))).toEqual([]);
  });

  it("hold one that refused on top of the trunk at the gates of this machine once those gates pass, and not one of the remote", () => {
    const onTop = [...toReview, approved, rebasedAs("b".repeat(40))];
    const refusedHere = [...onTop, refusedAtOnceBy("tests")];
    const refusedByRemote = [...onTop, passedHere, refusedAtOnceBy("static")];
    expect(checksAfter(...refusedHere, ...round(passedHere))).toEqual(["tests"]);
    expect(checksAfter(...refusedByRemote, ...round(passedHere))).toEqual([]);
  });

  it("hold none that refused at the remote after a round on top of the trunk that asked the gates of this machine alone", () => {
    const onTop = [approved, rebasedAs("b".repeat(40))];
    const refusedByRemote = [...toReview, ...onTop, passedHere, refusedAtOnceBy("static")];
    const againOnTop = [...refusedByRemote, ...round(passed), sealed, changed(), ...onTop];
    expect(checksAfter(...againOnTop, passed, clashed)).toEqual([]);
    expect(checksAfter(...againOnTop, passedHere, passed, clashed)).toEqual(["static"]);
  });

  it("pass on top of the trunk when they refused it there and the trunk moved again", () => {
    const inTrunk = [...toReview, approved, rebasedAs("b".repeat(40))];
    const ready = told(LIMITS, oneStep(), ...inTrunk).after;
    if (ready.status !== "reverifying") throw new Error(ready.status);
    const refusals = [
      { gate: "tests", awaits: "gates" },
      { gate: "static", awaits: "checks" },
    ] as const;
    const refusing = { ...ready, movement: { ...ready.movement, refusals } };
    expect(movedIn(told(LIMITS, refusing, passedHere).after).checks).toEqual(["tests"]);
    expect(movedIn(told(LIMITS, refusing, passedHere, passed).after).checks).toEqual(["tests", "static"]);
    expect(told(LIMITS, refusing, passed, clashed).after).toMatchObject({
      status: "ready",
      feedback: { kind: "conflict" },
    });
  });
});

import { describe, expect, it } from "vitest";
import {
  fittedInterviewAnswerFrom,
  type GivenInterviewAnswer,
  type GivenInterviewImprovement,
  givenInterviewAnswer,
  givenInterviewImprovement,
  givenInterviewPoint,
  givenInterviewUnit,
} from "../../testing/interviews.ts";
import { checkInterviewAnswer } from "../interview-checks.ts";
import { buildIntentOfUnit } from "../interview-fitting.ts";
import { takeImprovements } from "../interview-improvements-taken.ts";

const NOT_TAKEN = "The improvements were not taken. What was wrong:";

function answerOfTwoUnits(improvements: GivenInterviewImprovement[]): GivenInterviewAnswer {
  return givenInterviewAnswer({
    behaviour: ["One.", "Two.", "Three.", "Four.", "Five."],
    decided: [givenInterviewPoint({ taken: "Taken.", source: { kind: "judgment" } })],
    units: [
      givenInterviewUnit({ name: "Read Orders", why: "Read.", holds: ["b2", "d1", "b3", "b5"] }),
      givenInterviewUnit({ name: "send-file", why: "Send.", holds: ["b1", "b4"], after: ["read-orders"] }),
    ],
    improvements,
  });
}

function checkedAnswerFrom(given: GivenInterviewAnswer) {
  const answer = fittedInterviewAnswerFrom(given);
  const checked = checkInterviewAnswer({ answer, streams: [], files: new Map() });
  if (checked.kind === "refused") throw new Error(checked.why);
  return checked.answer;
}

function answerOnceTaken(given: GivenInterviewAnswer, ids: readonly string[]) {
  const taken = takeImprovements(checkedAnswerFrom(given), ids);
  if (taken.kind !== "taken") throw new Error(taken.why);
  return taken.answer;
}

function intentsOnceTaken(given: GivenInterviewAnswer, ids: readonly string[]): string[] {
  const answer = answerOnceTaken(given, ids);
  return answer.units.map((unit) => buildIntentOfUnit(unit, answer).replaceAll("\n", " "));
}

function whyNotTaken(given: GivenInterviewAnswer, ids: readonly string[]): string {
  const taken = takeImprovements(fittedInterviewAnswerFrom(given), ids);
  if (taken.kind !== "refused") throw new Error("The improvements were not refused.");
  return taken.why;
}

describe("an improvement that the owner takes", () => {
  it("stands where the statement it replaces stood, in the unit that held it, and nowhere else", () => {
    const given = answerOfTwoUnits([
      givenInterviewImprovement({ replaces: ["b3"], statements: ["New.", "Newer."], unit: "send-file" }),
      givenInterviewImprovement({ replaces: ["b1"], statements: ["Not taken."] }),
    ]);
    expect(intentsOnceTaken(given, ["i1"])).toEqual([
      "Read. Two. New. Newer. Five. Taken.",
      "Send. One. Four.",
    ]);
  });

  it("stands where the first of its replaced statements stood when one unit held them all", () => {
    const given = answerOfTwoUnits([
      givenInterviewImprovement({ replaces: ["b5", "b2"], statements: ["New."] }),
    ]);
    expect(intentsOnceTaken(given, ["i1"])).toEqual(["Read. New. Three. Taken.", "Send. One. Four."]);
  });

  it("goes to the first of the units that held what it replaces, where that unit held it", () => {
    const given = answerOfTwoUnits([
      givenInterviewImprovement({ replaces: ["b1", "b3"], statements: ["New.", "Newer."] }),
    ]);
    expect(intentsOnceTaken(given, ["i1"])).toEqual(["Read. Two. New. Newer. Five. Taken.", "Send. Four."]);
  });

  it("stands after the statements of the unit that it names when it replaces nothing", () => {
    const given = answerOfTwoUnits([
      givenInterviewImprovement({ replaces: [], statements: ["First new."], unit: "send-file" }),
      givenInterviewImprovement({ replaces: [], statements: ["Second new."], unit: "read-orders" }),
      givenInterviewImprovement({ replaces: [], statements: ["Third new."], unit: "Send File" }),
    ]);
    expect(intentsOnceTaken(given, ["i3", "i1", "i2"])).toEqual([
      "Read. Two. Three. Five. Second new. Taken.",
      "Send. One. Four. First new. Third new.",
    ]);
  });

  it("gives its statements ids of their own, and leaves all else of the answer as it was", () => {
    const given = answerOfTwoUnits([
      givenInterviewImprovement({ replaces: ["b3"] }),
      givenInterviewImprovement({ replaces: ["b2", "b4"], statements: ["New.", "Newer."] }),
    ]);
    const { improvements: _improvements, ...asked } = checkedAnswerFrom(given);
    expect(answerOnceTaken(given, ["i2"])).toEqual({
      ...asked,
      behaviour: [
        { id: "b1", statement: "One." },
        { id: "i2.1", statement: "New." },
        { id: "i2.2", statement: "Newer." },
        { id: "b3", statement: "Three." },
        { id: "b5", statement: "Five." },
      ],
      units: [
        { ...asked.units[0], holds: ["d1", "b3", "b5", "i2.1", "i2.2"] },
        { ...asked.units[1], holds: ["b1"] },
      ],
    });
    expect(answerOnceTaken(given, [])).toEqual(asked);
  });

  it("is taken once when it is named twice", () => {
    const given = answerOfTwoUnits([givenInterviewImprovement({ replaces: [], unit: "send-file" })]);
    expect(answerOnceTaken(given, ["i1", "i1"])).toEqual(answerOnceTaken(given, ["i1"]));
  });
});

describe("improvements that cannot be taken", () => {
  it("make the intent of a unit one character too long, and fit when it is exactly full", () => {
    const behaviour = Array.from({ length: 21 }, () => "x".repeat(300));
    const holds = behaviour.map((_, index) => `b${index + 1}`);
    const answerWith = (chars: number) =>
      givenInterviewAnswer({
        behaviour,
        decided: [],
        units: [givenInterviewUnit({ why: "w".repeat(chars), holds })],
        improvements: [
          givenInterviewImprovement({ statements: Array.from({ length: 4 }, () => "x".repeat(300)) }),
          givenInterviewImprovement({ replaces: [], statements: ["y".repeat(300)], unit: "export-orders" }),
          givenInterviewImprovement({ replaces: [], statements: ["z".repeat(299)], unit: "export-orders" }),
        ],
      });
    const ids = ["i1", "i2", "i3"];
    expect(intentsOnceTaken(answerWith(175), ids).map(({ length }) => length)).toEqual([8_000]);
    expect(whyNotTaken(answerWith(176), ids)).toBe(
      `${NOT_TAKEN} units.0 (the intent of the unit export-orders has 8001 characters, and the most is 8000).`,
    );
    expect(intentsOnceTaken(answerWith(176), ["i1", "i2"]).map(({ length }) => length)).toEqual([7_701]);
  });

  it("are not of the answer, and nothing is taken for the ones that are", () => {
    const given = answerOfTwoUnits([givenInterviewImprovement()]);
    expect(whyNotTaken(given, ["i1", "i2", "b1"])).toBe(
      `${NOT_TAKEN} improvements (no improvement has the id i2); improvements (no improvement has the id b1).`,
    );
    expect(whyNotTaken(given, ["n".repeat(400)])).toBe(
      `${NOT_TAKEN} improvements (no improvement has the id ${"n".repeat(24)} [cut]).`,
    );
  });

  it("leave a statement that no unit holds, in an answer whose coverage was not checked", () => {
    const heldByNone = (improvement: GivenInterviewImprovement) =>
      givenInterviewAnswer({
        behaviour: ["One.", "Two."],
        decided: [],
        units: [givenInterviewUnit({ holds: ["b1"] })],
        improvements: [improvement],
      });
    const replacesOneOfNoUnit = givenInterviewImprovement({ replaces: ["b2"] });
    expect(whyNotTaken(heldByNone(replacesOneOfNoUnit), ["i1"])).toBe(
      `${NOT_TAKEN} behaviour.1 (the statement i1.1 is held by no unit).`,
    );
    const goesNowhere = givenInterviewImprovement({ replaces: [] });
    expect(whyNotTaken(heldByNone(goesNowhere), ["i1"])).toBe(
      `${NOT_TAKEN} behaviour.1 (the statement b2 is held by no unit); behaviour.2 (the statement i1.1 is held by no unit).`,
    );
  });

  it("leave a point that no unit holds, in an answer whose coverage was not checked", () => {
    const given = givenInterviewAnswer({ improvements: [givenInterviewImprovement()] });
    expect(whyNotTaken(given, ["i1"])).toBe(`${NOT_TAKEN} decided.0 (the point d1 is held by no unit).`);
  });
});

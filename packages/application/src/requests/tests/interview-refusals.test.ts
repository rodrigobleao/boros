import { describe, expect, it } from "vitest";
import {
  fittedInterviewAnswerFrom,
  givenInterviewAnswer,
  givenInterviewPoint,
  givenInterviewUnit,
  givenUnsettled,
  whyInterviewAnswerRefused,
} from "../../testing/interviews.ts";
import { buildIntentOfUnit, fitInterviewAnswer } from "../interview-fitting.ts";

const REFUSED = "The interview ended without the answer that was asked. What was wrong:";

function copies<Entry>(count: number, entry: Entry): Entry[] {
  return Array.from({ length: count }, () => entry);
}

describe("an answer that is refused", () => {
  it.each([
    { field: "behaviour", most: 30, entry: "A statement" },
    { field: "decided", most: 12, entry: givenInterviewPoint() },
    { field: "units", most: 8, entry: givenInterviewUnit() },
    { field: "unsettled", most: 3, entry: givenUnsettled },
  ])("has one entry more in $field than the $most that are taken", ({ field, most, entry }) => {
    const whole = fitInterviewAnswer({ ...givenInterviewAnswer(), [field]: copies(most, entry) });
    expect(whole).toMatchObject({ kind: "fitted", answer: { cutFields: [] } });
    expect(whyInterviewAnswerRefused({ ...givenInterviewAnswer(), [field]: copies(most + 1, entry) })).toBe(
      `${REFUSED} ${field} (it has ${most + 1} entries, and the most is ${most}).`,
    );
  });

  it("has a unit whose intent is one character too long", () => {
    const behaviour = copies(26, "x".repeat(300));
    const holds = behaviour.map((_, index) => `b${index + 1}`);
    const units = (chars: number) => [
      givenInterviewUnit(),
      givenInterviewUnit({ name: "read-orders", why: "w".repeat(chars), holds }),
    ];
    const whole = fittedInterviewAnswerFrom(givenInterviewAnswer({ behaviour, units: units(174) }));
    expect(whole.units.map((unit) => buildIntentOfUnit(unit, whole).length)).toEqual([336, 8_000]);
    expect(whyInterviewAnswerRefused(givenInterviewAnswer({ behaviour, units: units(175) }))).toBe(
      `${REFUSED} units.1 (the intent of the unit read-orders has 8001 characters, and the most is 8000).`,
    );
  });

  it("is not refused for a unit whose intent passes what a request aims at", () => {
    const behaviour = copies(7, "x".repeat(300));
    const holds = behaviour.map((_, index) => `b${index + 1}`);
    const given = givenInterviewAnswer({ behaviour, units: [givenInterviewUnit({ why: "w", holds })] });
    const answer = fittedInterviewAnswerFrom(given);
    expect(answer.units.map((unit) => buildIntentOfUnit(unit, answer).length)).toEqual([2_108]);
    expect(answer.cutFields).toEqual([]);
  });

  it("is not refused for an intent that is too long only before its texts are cut", () => {
    const answer = fittedInterviewAnswerFrom(givenInterviewAnswer({ behaviour: ["x".repeat(5_000)] }));
    expect(answer.cutFields).toEqual(["behaviour.0"]);
  });

  it("has a unit and no statement", () => {
    const units = [givenInterviewUnit({ holds: ["d1"] })];
    expect(whyInterviewAnswerRefused(givenInterviewAnswer({ behaviour: [], units }))).toBe(
      `${REFUSED} behaviour (an answer with a unit has at least one statement).`,
    );
  });

  it.each(["behaviour", "decided"] as const)("has entries only in %s, and no unit", (only) => {
    const given = givenInterviewAnswer({ behaviour: [], decided: [], units: [] });
    expect(whyInterviewAnswerRefused({ ...given, [only]: givenInterviewAnswer()[only] })).toBe(
      `${REFUSED} units (an answer with no unit has no statement and no point).`,
    );
  });

  it("has a unit that holds what the answer does not have", () => {
    const units = [
      givenInterviewUnit(),
      givenInterviewUnit({ name: "read-orders", holds: ["b1", "b2", "d1"] }),
    ];
    expect(whyInterviewAnswerRefused(givenInterviewAnswer({ units }))).toBe(
      `${REFUSED} units.1.holds (the unit read-orders holds b2, and no statement or point has that id).`,
    );
  });

  it("has a unit that holds what the answer does not have and is too long without it", () => {
    const behaviour = copies(27, "x".repeat(300));
    const holds = [...behaviour.map((_, index) => `b${index + 1}`), "b28"];
    const units = [givenInterviewUnit({ why: "w", holds })];
    expect(whyInterviewAnswerRefused(givenInterviewAnswer({ behaviour, units }))).toBe(
      `${REFUSED} units.0.holds (the unit export-orders holds b28, and no statement or point has that id); units.0 (the intent of the unit export-orders has 8128 characters, and the most is 8000).`,
    );
  });

  it("is told everything that is wrong together, as far as a refusal tells", () => {
    const given = givenInterviewAnswer({
      behaviour: copies(31, "A statement"),
      decided: copies(13, givenInterviewPoint()),
      units: [givenInterviewUnit({ holds: ["b32"] })],
    });
    const lists =
      "behaviour (it has 31 entries, and the most is 30); decided (it has 13 entries, and the most is 12)";
    expect(whyInterviewAnswerRefused(given)).toBe(
      `${REFUSED} ${lists}; units.0.holds (the unit export-orders holds b32, and no statement or point has that id).`,
    );
    expect(whyInterviewAnswerRefused({ ...given, unsettled: copies(4, givenUnsettled) })).toBe(
      `${REFUSED} ${lists}; unsettled (it has 4 entries, and the most is 3); and 1 more.`,
    );
  });

  it("is told whole, however long the names and the ids that it gave", () => {
    const holds = ["u", "v", "x", "y"].map((letter) => letter.repeat(400));
    const units = [givenInterviewUnit({ name: "n".repeat(400), holds })];
    const told = (letter: string) =>
      `units.0.holds (the unit ${"n".repeat(24)} [cut] holds ${letter.repeat(24)} [cut], and no statement or point has that id)`;
    expect(whyInterviewAnswerRefused(givenInterviewAnswer({ units }))).toBe(
      `${REFUSED} ${told("u")}; ${told("v")}; ${told("x")}; and 1 more.`,
    );
  });

  it("is not in the shape that was asked", () => {
    expect(
      whyInterviewAnswerRefused(givenInterviewAnswer({ units: [givenInterviewUnit({ why: " \n " })] })),
    ).toBe(`${REFUSED} units.0.why (the text is blank).`);
  });
});

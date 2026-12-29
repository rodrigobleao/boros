import { describe, expect, it } from "vitest";
import {
  fittedInterviewAnswerFrom,
  type GivenInterviewAnswer,
  givenInterviewAnswer,
  givenInterviewUnit,
} from "../../testing/interviews.ts";
import { checkInterviewAnswer } from "../interview-checks.ts";

const REFUSED = "The interview ended without the answer that was asked. What was wrong:";

const FILES = new Map([["src/export.ts", `${"\n".repeat(11)}const SEPARATOR = ",";\n`]]);

const FOUR_STATEMENTS = ["First", "Second", "Third", "Fourth"];

function whyRefused(given: GivenInterviewAnswer, streams: string[] = []): string {
  const checked = checkInterviewAnswer({ answer: fittedInterviewAnswerFrom(given), streams, files: FILES });
  if (checked.kind !== "refused") throw new Error("The answer was not refused.");
  return checked.why;
}

function expectPassed(given: GivenInterviewAnswer, streams: string[] = []) {
  const answer = fittedInterviewAnswerFrom(given);
  const checked = checkInterviewAnswer({ answer, streams, files: FILES });
  expect(checked).toEqual({
    kind: "passed",
    answer,
    pointsWithSourceNotFound: [],
    improvementsWithSourceNotFound: [],
    marketEntriesNotFound: 0,
    unitsWithManyPoints: [],
  });
}

describe("the coverage of an answer", () => {
  it("refuses a statement that no unit holds", () => {
    const units = [givenInterviewUnit({ holds: ["b1", "d1"] })];
    expect(whyRefused(givenInterviewAnswer({ behaviour: ["First", "Second"], units }))).toBe(
      `${REFUSED} behaviour.1 (the statement b2 is held by no unit).`,
    );
  });

  it("refuses a statement that two units hold", () => {
    const units = [
      givenInterviewUnit({ holds: ["b1", "d1"] }),
      givenInterviewUnit({ name: "send-file", holds: ["b1"] }),
    ];
    expect(whyRefused(givenInterviewAnswer({ units }))).toBe(
      `${REFUSED} behaviour.0 (the statement b1 is held by export-orders and send-file, and a statement is held by one unit alone).`,
    );
  });

  it("refuses a point that no unit holds", () => {
    expect(whyRefused(givenInterviewAnswer())).toBe(
      `${REFUSED} decided.0 (the point d1 is held by no unit).`,
    );
  });

  it("lets several units hold one point", () => {
    const units = [
      givenInterviewUnit({ holds: ["b1", "d1"] }),
      givenInterviewUnit({ name: "send-file", holds: ["b2", "d1"] }),
    ];
    expectPassed(givenInterviewAnswer({ behaviour: ["First", "Second"], units }));
  });
});

describe("the units of an answer as requests", () => {
  it("refuses a unit whose fitted name a stream of the project has", () => {
    const units = [givenInterviewUnit({ name: "Export Orders", holds: ["b1", "d1"] })];
    expect(whyRefused(givenInterviewAnswer({ units }), ["export-orders"])).toBe(
      `${REFUSED} units.0.name (the unit Export Orders becomes the stream export-orders, and the project has a stream of that name).`,
    );
  });

  it("tells a long name cut", () => {
    const name = "x".repeat(50);
    const units = [givenInterviewUnit({ name, holds: ["b1", "d1"] })];
    const told = `${"x".repeat(24)} [cut]`;
    expect(whyRefused(givenInterviewAnswer({ units }), ["x".repeat(40)])).toBe(
      `${REFUSED} units.0.name (the unit ${told} becomes the stream ${told}, and the project has a stream of that name).`,
    );
  });

  it("refuses two units whose names fit to the same name", () => {
    const units = [
      givenInterviewUnit({ holds: ["b1", "d1"] }),
      givenInterviewUnit({ name: "Export_Orders!", holds: ["b2"] }),
    ];
    expect(whyRefused(givenInterviewAnswer({ behaviour: ["First", "Second"], units }))).toBe(
      `${REFUSED} units.1.name (the unit Export_Orders! becomes the stream export-orders, as the unit export-orders does).`,
    );
  });

  it("tells both problems of a name that a stream and another unit have", () => {
    const units = [
      givenInterviewUnit({ holds: ["b1", "d1"] }),
      givenInterviewUnit({ name: "Export_Orders!", holds: ["b2"] }),
    ];
    expect(
      whyRefused(givenInterviewAnswer({ behaviour: ["First", "Second"], units }), ["export-orders"]),
    ).toBe(
      `${REFUSED} units.0.name (the unit export-orders becomes the stream export-orders, and the project has a stream of that name); units.1.name (the unit Export_Orders! becomes the stream export-orders, and the project has a stream of that name); units.1.name (the unit Export_Orders! becomes the stream export-orders, as the unit export-orders does).`,
    );
  });

  it("refuses a unit whose name fits to nothing", () => {
    const units = [givenInterviewUnit({ name: "¿¡ ...", holds: ["b1", "d1"] })];
    expect(whyRefused(givenInterviewAnswer({ units }))).toBe(
      `${REFUSED} units.0.name (the name of the unit ¿¡ ... has no letter from a to z and no digit).`,
    );
  });

  it("refuses an edge to nothing", () => {
    const units = [givenInterviewUnit({ holds: ["b1", "d1"], after: ["billing", "read-orders"] })];
    expect(whyRefused(givenInterviewAnswer({ units }), ["billing"])).toBe(
      `${REFUSED} units.0.after.1 (the unit export-orders comes after read-orders, and no unit of the answer or stream of the project has that name).`,
    );
  });

  it("refuses a cycle of two units once, and names only the units of the cycle", () => {
    const units = [
      givenInterviewUnit({ holds: ["b1", "d1"], after: ["read-orders", "count-orders"] }),
      givenInterviewUnit({ name: "read-orders", holds: ["b2"], after: ["Export Orders"] }),
      givenInterviewUnit({ name: "send-file", holds: ["b3"], after: ["export-orders"] }),
      givenInterviewUnit({ name: "count-orders", holds: ["b4"] }),
    ];
    expect(whyRefused(givenInterviewAnswer({ behaviour: FOUR_STATEMENTS, units }))).toBe(
      `${REFUSED} units.0.after (the units export-orders and read-orders come after one another).`,
    );
  });

  it("refuses a unit that comes after itself", () => {
    const units = [givenInterviewUnit({ holds: ["b1", "d1"], after: ["Export Orders"] })];
    expect(whyRefused(givenInterviewAnswer({ units }))).toBe(
      `${REFUSED} units.0.after (the unit export-orders comes after itself).`,
    );
  });

  it("passes an edge to a stream of the project", () => {
    const units = [givenInterviewUnit({ holds: ["b1", "d1"], after: ["billing"] })];
    expectPassed(givenInterviewAnswer({ units }), ["billing"]);
  });

  it("makes no cycle of an edge to a stream of the project that a unit is also named", () => {
    const units = [
      givenInterviewUnit({ name: "billing", holds: ["b1", "d1"], after: ["send-file"] }),
      givenInterviewUnit({ name: "send-file", holds: ["b2"], after: ["billing"] }),
    ];
    expect(whyRefused(givenInterviewAnswer({ behaviour: ["First", "Second"], units }), ["billing"])).toBe(
      `${REFUSED} units.0.name (the unit billing becomes the stream billing, and the project has a stream of that name).`,
    );
  });
});

describe("an answer that is checked", () => {
  it("is refused once for all its problems, those of coverage first", () => {
    const units = [givenInterviewUnit({ name: "billing", after: ["nowhere"] })];
    expect(whyRefused(givenInterviewAnswer({ units }), ["billing"])).toBe(
      `${REFUSED} decided.0 (the point d1 is held by no unit); units.0.name (the unit billing becomes the stream billing, and the project has a stream of that name); units.0.after.0 (the unit billing comes after nowhere, and no unit of the answer or stream of the project has that name).`,
    );
  });

  it("passes as it was given, names included", () => {
    const units = [
      givenInterviewUnit({ name: "Export Orders", holds: ["b1", "d1"] }),
      givenInterviewUnit({ name: "Send the file", holds: ["b2"], after: ["export-orders", "billing"] }),
    ];
    expectPassed(givenInterviewAnswer({ behaviour: ["First", "Second"], units }), ["billing"]);
  });

  it("passes with no unit", () => {
    expectPassed(givenInterviewAnswer({ behaviour: [], decided: [], units: [] }));
  });
});

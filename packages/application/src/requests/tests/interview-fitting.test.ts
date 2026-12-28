import { describe, expect, it } from "vitest";
import {
  fittedInterviewAnswerFrom,
  type GivenInterviewAnswer,
  givenInterviewAnswer,
  givenInterviewPoint,
  givenInterviewUnit,
  givenUnsettled,
} from "../../testing/interviews.ts";
import {
  buildIntentOfUnit,
  type FittedInterviewAnswer,
  fitInterviewAnswer,
  orderPointsByCostOfChange,
} from "../interview-fitting.ts";

describe("an answer of an interview that is within its limits", () => {
  it("is kept as it was given, with an id for each statement and each point by its place", () => {
    const second = givenInterviewPoint({ taken: "The header is in English", source: { kind: "judgment" } });
    const given = givenInterviewAnswer({
      behaviour: ["The first statement", "The second statement"],
      decided: [givenInterviewPoint(), second],
      units: [givenInterviewUnit({ holds: ["d2", "b1", "b2", "d1"], after: ["read-orders"] })],
    });
    expect(fitInterviewAnswer(given)).toEqual({
      kind: "fitted",
      answer: {
        ...given,
        behaviour: [
          { id: "b1", statement: "The first statement" },
          { id: "b2", statement: "The second statement" },
        ],
        decided: [
          { id: "d1", ...givenInterviewPoint() },
          { id: "d2", ...second },
        ],
        cutFields: [],
      },
    });
  });

  it("may say that the command says too little, with no unit, no statement and no point", () => {
    const given = givenInterviewAnswer({ behaviour: [], decided: [], units: [] });
    expect(fittedInterviewAnswerFrom(given)).toEqual({ ...given, cutFields: [] });
  });

  it("holds an id once in a unit that names it twice", () => {
    const units = [givenInterviewUnit({ holds: ["b1", "d1", " b1 ", "d1"] })];
    expect(fittedInterviewAnswerFrom(givenInterviewAnswer({ units })).units[0]?.holds).toEqual(["b1", "d1"]);
  });
});

type SizedText = {
  readonly field: string;
  readonly most: number;
  readonly giveText: (text: string) => Partial<GivenInterviewAnswer>;
  readonly readText: (answer: FittedInterviewAnswer) => string | undefined;
};

const SIZED_TEXTS: readonly SizedText[] = [
  {
    field: "understood",
    most: 500,
    giveText: (understood) => ({ understood }),
    readText: ({ understood }) => understood,
  },
  {
    field: "said.1",
    most: 200,
    giveText: (text) => ({ said: ["short", text] }),
    readText: ({ said }) => said[1],
  },
  {
    field: "behaviour.1",
    most: 300,
    giveText: (text) => ({ behaviour: ["short", text] }),
    readText: ({ behaviour }) => behaviour[1]?.statement,
  },
  {
    field: "decided.1.point",
    most: 200,
    giveText: (point) => ({ decided: [givenInterviewPoint(), givenInterviewPoint({ point })] }),
    readText: ({ decided }) => decided[1]?.point,
  },
  {
    field: "decided.0.taken",
    most: 300,
    giveText: (taken) => ({ decided: [givenInterviewPoint({ taken })] }),
    readText: ({ decided }) => decided[0]?.taken,
  },
  {
    field: "decided.0.reason",
    most: 300,
    giveText: (reason) => ({ decided: [givenInterviewPoint({ reason })] }),
    readText: ({ decided }) => decided[0]?.reason,
  },
  {
    field: "decided.0.source.quote",
    most: 200,
    giveText: (quote) => ({
      decided: [givenInterviewPoint({ source: { kind: "rule", path: "AGENTS.md", quote } })],
    }),
    readText: ({ decided }) => {
      const source = decided[0]?.source;
      return source?.kind === "rule" ? source.quote : undefined;
    },
  },
  {
    field: "out.1",
    most: 200,
    giveText: (text) => ({ out: ["short", text] }),
    readText: ({ out }) => out[1],
  },
  {
    field: "units.1.why",
    most: 300,
    giveText: (why) => ({ units: [givenInterviewUnit(), givenInterviewUnit({ why })] }),
    readText: ({ units }) => units[1]?.why,
  },
  {
    field: "unsettled.1.what",
    most: 200,
    giveText: (what) => ({ unsettled: [givenUnsettled, { ...givenUnsettled, what }] }),
    readText: (answer) => answer.unsettled[1]?.what,
  },
  {
    field: "unsettled.0.why",
    most: 300,
    giveText: (why) => ({ unsettled: [{ ...givenUnsettled, why }] }),
    readText: (answer) => answer.unsettled[0]?.why,
  },
  {
    field: "unsettled.0.taken",
    most: 300,
    giveText: (taken) => ({ unsettled: [{ ...givenUnsettled, taken }] }),
    readText: (answer) => answer.unsettled[0]?.taken,
  },
];

describe("a text of an answer over its length", () => {
  it.each(SIZED_TEXTS)("is whole at the limit of $field and cut one past it", (sized) => {
    const { field, most, giveText, readText } = sized;
    const whole = fittedInterviewAnswerFrom(givenInterviewAnswer(giveText("x".repeat(most))));
    expect(readText(whole)).toBe("x".repeat(most));
    expect(whole.cutFields).toEqual([]);

    const cut = fittedInterviewAnswerFrom(givenInterviewAnswer(giveText("x".repeat(most + 1))));
    expect(readText(cut)).toBe(`${"x".repeat(most - " [cut]".length)} [cut]`);
    expect(cut.cutFields).toEqual([field]);
  });

  it("is measured after it was put on one line", () => {
    const answer = fittedInterviewAnswerFrom(
      givenInterviewAnswer({ understood: `\n${"xy \n\t ".repeat(167)}` }),
    );
    expect(answer.understood).toBe("xy ".repeat(167).trim());
    expect(answer.cutFields).toEqual([]);
  });

  it("leaves a path and the name of a unit whole", () => {
    const path = `docs/${"x".repeat(600)}.md`;
    const name = "x".repeat(600);
    const answer = fittedInterviewAnswerFrom(
      givenInterviewAnswer({
        decided: [givenInterviewPoint({ source: { kind: "code", path, quote: "the words" } })],
        units: [givenInterviewUnit({ name })],
      }),
    );
    expect(answer.decided[0]?.source).toEqual({ kind: "code", path, quote: "the words" });
    expect(answer.units[0]?.name).toBe(name);
    expect(answer.cutFields).toEqual([]);
  });
});

describe("the sentences of an answer that are too many", () => {
  it.each(["said", "out"] as const)("are all kept at ten of %s, and the first ten past it", (field) => {
    const eleven = Array.from({ length: 11 }, (_, index) => `Sentence ${index}`);
    const ten = eleven.slice(0, 10);
    const whole = fittedInterviewAnswerFrom(givenInterviewAnswer({ [field]: ten }));
    expect(whole[field]).toEqual(ten);
    expect(whole.cutFields).toEqual([]);

    const cut = fittedInterviewAnswerFrom(givenInterviewAnswer({ [field]: eleven }));
    expect(cut[field]).toEqual(ten);
    expect(cut.cutFields).toEqual([field]);
  });
});

describe("the intent of a unit", () => {
  it("is its reason, its statements and what is taken for its points, in the order of the answer", () => {
    const answer = {
      behaviour: ["First.", "Second.", "Third."].map((statement, index) => ({
        id: `b${index + 1}`,
        statement,
      })),
      decided: ["One.", "Two.", "Three."].map((taken, index) => ({
        ...givenInterviewPoint({ taken }),
        id: `d${index + 1}`,
      })),
    };
    const unit = { why: "Why.", holds: ["d3", "b3", "d1", "b1"] };
    expect(buildIntentOfUnit(unit, answer)).toBe("Why.\nFirst.\nThird.\nOne.\nThree.");
  });
});

describe("the points of an answer as they are shown", () => {
  it("are the ones that cannot be taken back, then the costly ones, then the cheap ones", () => {
    const changes = ["cheap", "one-way", "costly", "cheap", "one-way"] as const;
    const decided = changes.map((change) => givenInterviewPoint({ change }));
    const shown = orderPointsByCostOfChange(
      fittedInterviewAnswerFrom(givenInterviewAnswer({ decided })).decided,
    );
    expect(shown.map(({ id }) => id)).toEqual(["d2", "d5", "d3", "d1", "d4"]);
  });
});

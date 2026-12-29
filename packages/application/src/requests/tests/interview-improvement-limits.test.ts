import { describe, expect, it } from "vitest";
import {
  fittedInterviewAnswerFrom,
  type GivenInterviewAnswer,
  givenInterviewAnswer,
  givenInterviewImprovement,
  givenInterviewMarketEntry,
  givenInterviewStage,
  givenInterviewUnit,
  whyInterviewAnswerRefused,
} from "../../testing/interviews.ts";
import { buildIntentOfUnit, type FittedInterviewAnswer, fitInterviewAnswer } from "../interview-fitting.ts";

const REFUSED = "The interview ended without the answer that was asked. What was wrong:";
const LOOKED_AT = "The name of the file was looked at, and it already says the month";
const ADDRESS = "https://example.com/export";

function copies<Entry>(count: number, entry: Entry): Entry[] {
  return Array.from({ length: count }, () => entry);
}

type SizedText = {
  readonly field: string;
  readonly most: number;
  readonly giveText: (text: string) => Partial<GivenInterviewAnswer>;
  readonly readText: (answer: FittedInterviewAnswer) => string | undefined;
};

function sizedTextOfImprovement(name: "asked" | "better" | "reason" | "cost", most: number): SizedText {
  return {
    field: `improvements.1.${name}`,
    most,
    giveText: (text) => ({
      improvements: [givenInterviewImprovement(), givenInterviewImprovement({ [name]: text })],
    }),
    readText: ({ improvements }) => improvements[1]?.[name],
  };
}

function sizedTextOfStage(name: "name" | "ends" | "why", most: number): SizedText {
  return {
    field: `stages.1.${name}`,
    most,
    giveText: (text) => ({
      asks: "project",
      stages: [givenInterviewStage(), givenInterviewStage({ [name]: text })],
    }),
    readText: ({ stages }) => stages[1]?.[name],
  };
}

const SIZED_TEXTS: readonly SizedText[] = [
  sizedTextOfImprovement("asked", 200),
  sizedTextOfImprovement("better", 300),
  sizedTextOfImprovement("reason", 300),
  sizedTextOfImprovement("cost", 200),
  {
    field: "improvements.0.statements.1",
    most: 300,
    giveText: (text) => ({ improvements: [givenInterviewImprovement({ statements: ["short", text] })] }),
    readText: ({ improvements }) => improvements[0]?.statements[1],
  },
  {
    field: "improvements.0.source.quote",
    most: 200,
    giveText: (quote) => ({
      improvements: [givenInterviewImprovement({ source: { kind: "rule", path: "AGENTS.md", quote } })],
    }),
    readText: ({ improvements }) => {
      const source = improvements[0]?.source;
      return source?.kind === "rule" ? source.quote : undefined;
    },
  },
  {
    field: "examined.1",
    most: 200,
    giveText: (text) => ({ examined: ["short", text] }),
    readText: ({ examined }) => examined[1],
  },
  {
    field: "market.1.does",
    most: 300,
    giveText: (does) => ({ market: [givenInterviewMarketEntry(), givenInterviewMarketEntry({ does })] }),
    readText: ({ market }) => market[1]?.does,
  },
  sizedTextOfStage("name", 100),
  sizedTextOfStage("ends", 300),
  sizedTextOfStage("why", 200),
];

describe("a text beside what was asked that is over its length", () => {
  it.each(SIZED_TEXTS)("is whole at the edge of $field and cut one past it", (sized) => {
    const { field, most, giveText, readText } = sized;
    const whole = fittedInterviewAnswerFrom(givenInterviewAnswer(giveText("x".repeat(most))));
    expect(readText(whole)).toBe("x".repeat(most));
    expect(whole.cutFields).toEqual([]);

    const cut = fittedInterviewAnswerFrom(givenInterviewAnswer(giveText("x".repeat(most + 1))));
    expect(readText(cut)).toBe(`${"x".repeat(most - " [cut]".length)} [cut]`);
    expect(cut.cutFields).toEqual([field]);
  });

  it("is cut with no mark when it is the quote of a page", () => {
    const fittedWith = (quote: string) => {
      const market = [givenInterviewMarketEntry({ source: { kind: "page", address: ADDRESS, quote } })];
      const answer = fittedInterviewAnswerFrom(givenInterviewAnswer({ market }));
      return { quote: answer.market[0]?.source.quote, cutFields: answer.cutFields };
    };
    expect(fittedWith("x".repeat(200))).toEqual({ quote: "x".repeat(200), cutFields: [] });
    expect(fittedWith(`${"x".repeat(200)}y`)).toEqual({
      quote: "x".repeat(200),
      cutFields: ["market.0.source.quote"],
    });
  });
});

describe("a list beside what was asked that is over its count", () => {
  const adds = givenInterviewImprovement({ replaces: [], unit: "export-orders" });
  it.each<{ field: string; most: number; give: (count: number) => Partial<GivenInterviewAnswer> }>([
    { field: "improvements", most: 5, give: (count) => ({ improvements: copies(count, adds) }) },
    {
      field: "improvements.1.statements",
      most: 5,
      give: (count) => ({
        improvements: [adds, givenInterviewImprovement({ statements: copies(count, "A statement") })],
      }),
    },
    { field: "examined", most: 5, give: (count) => ({ examined: copies(count, LOOKED_AT) }) },
    {
      field: "stages",
      most: 8,
      give: (count) => ({ asks: "project", stages: copies(count, givenInterviewStage()) }),
    },
  ])("refuses the answer one past the $most of $field, and not at them", ({ field, most, give }) => {
    const whole = fitInterviewAnswer(givenInterviewAnswer(give(most)));
    expect(whole).toMatchObject({ kind: "fitted", answer: { cutFields: [] } });
    expect(whyInterviewAnswerRefused(givenInterviewAnswer(give(most + 1)))).toBe(
      `${REFUSED} ${field} (it has ${most + 1} entries, and the most is ${most}).`,
    );
  });

  it("keeps the first eight of what others do, and says that the list was cut", () => {
    const nine = Array.from({ length: 9 }, (_, index) =>
      givenInterviewMarketEntry({ does: `Shop ${index + 1}` }),
    );
    const whole = fittedInterviewAnswerFrom(givenInterviewAnswer({ market: nine.slice(0, 8) }));
    const cut = fittedInterviewAnswerFrom(givenInterviewAnswer({ market: nine }));
    expect(cut.market).toEqual(nine.slice(0, 8).map((entry, index) => ({ id: `m${index + 1}`, ...entry })));
    expect(cut.market).toEqual(whole.market);
    expect([whole.cutFields, cut.cutFields]).toEqual([[], ["market"]]);
  });
});

describe("an answer that looked for what could be better", () => {
  it("keeps its improvements beside what was asked, each with an id by its place", () => {
    const first = givenInterviewImprovement();
    const second = givenInterviewImprovement({ replaces: [], unit: "export-orders" });
    const given = givenInterviewAnswer({ improvements: [first, second], examined: [] });
    const answer = fittedInterviewAnswerFrom(given);
    expect(answer.improvements).toEqual([
      { id: "i1", ...first },
      { id: "i2", ...second },
    ]);
    const asked = fittedInterviewAnswerFrom(givenInterviewAnswer());
    expect([answer.behaviour, answer.units]).toEqual([asked.behaviour, asked.units]);
  });

  it("holds a statement once in an improvement that names it twice", () => {
    const improvements = [givenInterviewImprovement({ replaces: ["b1", " b1 "] })];
    const answer = fittedInterviewAnswerFrom(givenInterviewAnswer({ improvements }));
    expect(answer.improvements[0]?.replaces).toEqual(["b1"]);
  });

  it("may have none when it says what was examined, and may have both", () => {
    const examined = [LOOKED_AT];
    const none = fittedInterviewAnswerFrom(givenInterviewAnswer({ improvements: [], examined }));
    expect([none.improvements, none.examined]).toEqual([[], examined]);
    const improvements = [givenInterviewImprovement()];
    const both = fittedInterviewAnswerFrom(givenInterviewAnswer({ improvements, examined }));
    expect([both.improvements.length, both.examined]).toEqual([1, examined]);
  });

  it("is refused with neither, also when it has no unit", () => {
    const why = `${REFUSED} examined (an answer with no improvement says what was examined, and why it stays as it was asked).`;
    const neither = givenInterviewAnswer({ improvements: [], examined: [] });
    expect(whyInterviewAnswerRefused(neither)).toBe(why);
    expect(whyInterviewAnswerRefused({ ...neither, behaviour: [], decided: [], units: [] })).toBe(why);
  });
});

describe("the stages of a project", () => {
  const EVERY_STAGE = [
    givenInterviewStage(),
    givenInterviewStage({
      name: "A file each month",
      ends: "The file is sent alone",
      why: "It needs the file",
    }),
    givenInterviewStage({ name: "Refunds", ends: "Refunds are in the file", why: "Few shops have them" }),
  ];

  it("are said with an id by their place, and no word of a later stage is in the intent of a unit", () => {
    const answer = fittedInterviewAnswerFrom(givenInterviewAnswer({ asks: "project", stages: EVERY_STAGE }));
    expect(answer.stages).toEqual(EVERY_STAGE.map((stage, index) => ({ id: `s${index + 1}`, ...stage })));
    expect(answer.units.map((unit) => buildIntentOfUnit(unit, answer))).toEqual([
      "Orders can be read outside the shop\nWith two orders in the month, the file has two lines after its header",
    ]);
  });

  it("are those that are left in the answer for a later stage, with the units of that stage", () => {
    const stages = EVERY_STAGE.slice(1);
    const units = [givenInterviewUnit({ name: "send-file", why: "The file is sent alone" })];
    const answer = fittedInterviewAnswerFrom(givenInterviewAnswer({ asks: "project", stages, units }));
    expect(answer.stages.map(({ id, name }) => [id, name])).toEqual([
      ["s1", "A file each month"],
      ["s2", "Refunds"],
    ]);
    expect(answer.units).toEqual(units);
  });

  it("may be none in a project that needs no more units than an answer has", () => {
    const given = givenInterviewAnswer({ asks: "project", stages: [] });
    expect(fittedInterviewAnswerFrom(given).stages).toEqual([]);
  });

  it.each(["feature", "fix", "upkeep"] as const)("refuse the answer when what was asked is %s", (asks) => {
    expect(whyInterviewAnswerRefused(givenInterviewAnswer({ asks, stages: EVERY_STAGE }))).toBe(
      `${REFUSED} stages (only a project has stages, and what was asked is of kind ${asks}).`,
    );
  });

  it("refuse the answer when the first of them has no unit", () => {
    const given = givenInterviewAnswer({ asks: "project", stages: EVERY_STAGE });
    expect(whyInterviewAnswerRefused({ ...given, behaviour: [], decided: [], units: [] })).toBe(
      `${REFUSED} units (an answer with stages has the units of the first).`,
    );
  });
});

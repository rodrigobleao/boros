import { describe, expect, it } from "vitest";
import type { Fetch } from "../../agent/run-fetches.ts";
import {
  fittedInterviewAnswerFrom,
  type GivenInterviewAnswer,
  type GivenInterviewImprovement,
  givenInterviewAnswer,
  givenInterviewImprovement,
  givenInterviewMarketEntry,
  givenInterviewUnit,
} from "../../testing/interviews.ts";
import { checkInterviewAnswer } from "../interview-checks.ts";

const REFUSED = "The interview ended without the answer that was asked. What was wrong:";
const ADDRESS = "https://example.com/export";
const QUOTE = "pick the first and the last day";
const PAGE = { kind: "page", address: ADDRESS, quote: QUOTE } as const;
const JUDGMENT = { kind: "judgment" } as const;
const FILES = new Map([["src/export.ts", `${"\n".repeat(11)}const SEPARATOR = ",";\n`]]);
const FETCHES: readonly Fetch[] = [{ status: "answered", address: ADDRESS, text: `You ${QUOTE}.` }];

function answerWithImprovements(
  improvements: GivenInterviewImprovement[],
  changed: Partial<GivenInterviewAnswer> = {},
): GivenInterviewAnswer {
  return givenInterviewAnswer({
    behaviour: ["First", "Second", "Third"],
    units: [
      givenInterviewUnit({ name: "Read Orders", holds: ["b1", "b2", "d1"] }),
      givenInterviewUnit({ name: "send-file", holds: ["b3"] }),
    ],
    improvements,
    ...changed,
  });
}

function checkGivenAnswer(given: GivenInterviewAnswer) {
  const answer = fittedInterviewAnswerFrom(given);
  return checkInterviewAnswer({ answer, streams: [], files: FILES, fetches: FETCHES });
}

function whyRefused(given: GivenInterviewAnswer): string {
  const checked = checkGivenAnswer(given);
  if (checked.kind !== "refused") throw new Error("The answer was not refused.");
  return checked.why;
}

function checkedPassing(given: GivenInterviewAnswer) {
  const checked = checkGivenAnswer(given);
  if (checked.kind === "refused") throw new Error(checked.why);
  return checked;
}

describe("what an improvement names", () => {
  it("passes when each statement is there and is replaced once, and each unit is there", () => {
    const given = answerWithImprovements([
      givenInterviewImprovement({ replaces: ["b3", "b1"] }),
      givenInterviewImprovement({ replaces: ["b2"], unit: "send-file" }),
      givenInterviewImprovement({ replaces: [], unit: "read_orders!" }),
    ]);
    expect(checkedPassing(given)).toMatchObject({
      answer: fittedInterviewAnswerFrom(given),
      improvementsWithSourceNotFound: [],
    });
  });

  it.each(["b4", "d1", "Second"])("is refused when it replaces %s, which is no statement", (replaced) => {
    const improvements = [
      givenInterviewImprovement(),
      givenInterviewImprovement({ replaces: ["b2", replaced] }),
    ];
    expect(whyRefused(answerWithImprovements(improvements))).toBe(
      `${REFUSED} improvements.1.replaces (the improvement i2 replaces ${replaced}, and no statement has that id).`,
    );
  });

  it("is refused when a statement is replaced by two improvements, for each such statement", () => {
    const improvements = [
      givenInterviewImprovement({ replaces: ["b1"] }),
      givenInterviewImprovement({ replaces: ["b3", "b2"] }),
      givenInterviewImprovement({ replaces: ["b2", "b1"] }),
    ];
    expect(whyRefused(answerWithImprovements(improvements))).toBe(
      `${REFUSED} improvements.2.replaces (the improvement i3 replaces b2, as the improvement i2 does); improvements.2.replaces (the improvement i3 replaces b1, as the improvement i1 does).`,
    );
  });

  it.each([{ replaces: [] }, { replaces: ["b1"] }])(
    "is refused when its unit is not there, whatever it replaces: $replaces",
    ({ replaces }) => {
      const improvements = [givenInterviewImprovement({ replaces, unit: "count-orders" })];
      expect(whyRefused(answerWithImprovements(improvements))).toBe(
        `${REFUSED} improvements.0.unit (the improvement i1 names the unit count-orders, and no unit of the answer has that name).`,
      );
    },
  );

  it("is refused when it replaces nothing and names no unit", () => {
    expect(whyRefused(answerWithImprovements([givenInterviewImprovement({ replaces: [] })]))).toBe(
      `${REFUSED} improvements.0.unit (the improvement i1 replaces no statement and names no unit).`,
    );
  });

  it("is told whole, however long the ids and the names that it gave", () => {
    const improvements = [
      givenInterviewImprovement({ replaces: ["u".repeat(400)] }),
      givenInterviewImprovement({ replaces: ["u".repeat(400)], unit: "v".repeat(400) }),
    ];
    const told = `${"u".repeat(24)} [cut]`;
    expect(whyRefused(answerWithImprovements(improvements))).toBe(
      `${REFUSED} improvements.0.replaces (the improvement i1 replaces ${told}, and no statement has that id); improvements.1.replaces (the improvement i2 replaces ${told}, and no statement has that id); improvements.1.replaces (the improvement i2 replaces ${told}, as the improvement i1 does); and 1 more.`,
    );
    const alone = [givenInterviewImprovement({ unit: "v".repeat(400) })];
    expect(whyRefused(answerWithImprovements(alone))).toBe(
      `${REFUSED} improvements.0.unit (the improvement i1 names the unit ${"v".repeat(24)} [cut], and no unit of the answer has that name).`,
    );
  });
});

describe("what an improvement rests on", () => {
  it("is held to the check of a point: one that is not found becomes a judgment, and is named", () => {
    const code = { kind: "code", path: "src/export.ts", line: 3, quote: 'const SEPARATOR = ",";' } as const;
    const sources = [
      code,
      { ...code, path: "src/missing.ts" },
      PAGE,
      { ...PAGE, address: `${ADDRESS}/` },
      JUDGMENT,
    ];
    const improvements = sources.map((source) =>
      givenInterviewImprovement({ source, replaces: [], unit: "send-file" }),
    );
    const given = answerWithImprovements(improvements);
    const before = fittedInterviewAnswerFrom(given);
    const { answer, improvementsWithSourceNotFound, pointsWithSourceNotFound } = checkedPassing(given);
    const shown = [{ ...code, line: 12 }, JUDGMENT, PAGE, JUDGMENT, JUDGMENT];
    expect(answer.improvements).toEqual(
      before.improvements.map((improvement, index) => ({ ...improvement, source: shown[index] })),
    );
    expect(improvementsWithSourceNotFound).toEqual(["i2", "i4"]);
    expect(pointsWithSourceNotFound).toEqual([]);
  });
});

describe("what others do", () => {
  it("is left out and counted when its page or its quote was not found, and the rest keep their ids", () => {
    const entryWith = (changed: Partial<typeof PAGE> | { quote: string } | { address: string }) =>
      givenInterviewMarketEntry({ source: { ...PAGE, ...changed } });
    const market = [
      entryWith({ address: "https://example.org/never-fetched" }),
      entryWith({}),
      entryWith({ quote: "words that the page does not hold" }),
      entryWith({ quote: "the first and the last day" }),
    ];
    const checked = checkedPassing(answerWithImprovements([], { market }));
    expect(checked.answer.market).toEqual([
      { id: "m2", ...market[1] },
      { id: "m4", ...market[3] },
    ]);
    expect(checked.marketEntriesNotFound).toBe(2);
  });

  it("is all left out when no page was fetched", () => {
    const market = [givenInterviewMarketEntry(), givenInterviewMarketEntry()];
    const answer = fittedInterviewAnswerFrom(answerWithImprovements([], { market }));
    const checked = checkInterviewAnswer({ answer, streams: [], files: FILES });
    expect(checked).toMatchObject({ kind: "passed", answer: { market: [] }, marketEntriesNotFound: 2 });
  });
});

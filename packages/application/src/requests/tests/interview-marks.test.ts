import { describe, expect, it } from "vitest";
import { MIN_QUOTE_CHARS } from "../../shared/text.ts";
import {
  fittedInterviewAnswerFrom,
  type GivenInterviewAnswer,
  type GivenInterviewPoint,
  givenInterviewAnswer,
  givenInterviewPoint,
  givenInterviewUnit,
} from "../../testing/interviews.ts";
import { checkInterviewAnswer, MIN_POINTS_TO_MARK_UNIT } from "../interview-checks.ts";

type GivenSource = GivenInterviewPoint["source"];

const EXPORT_FILE = [
  "",
  'import { rows } from "./rows.ts";',
  "",
  "export function writeOrders() {",
  "\treturn rows",
  '    .join(",");',
  "}",
  "",
].join("\n");

const FILES = new Map([
  ["src/export.ts", EXPORT_FILE],
  ["AGENTS.md", "# Rules\r\n\r\nEvery file ends\r\nwith a line end.\r\n"],
]);

const JUDGMENT = { kind: "judgment" } as const;

function checkedPassing(given: GivenInterviewAnswer, files: ReadonlyMap<string, string> = FILES) {
  const checked = checkInterviewAnswer({ answer: fittedInterviewAnswerFrom(given), streams: [], files });
  if (checked.kind === "refused") throw new Error(checked.why);
  return checked;
}

function answerWithSources(sources: readonly GivenSource[]): GivenInterviewAnswer {
  const decided = sources.map((source) => givenInterviewPoint({ source }));
  const holds = ["b1", ...sources.map((_, index) => `d${index + 1}`)];
  return givenInterviewAnswer({ decided, units: [givenInterviewUnit({ holds })] });
}

function expectSource(given: GivenSource, shown: GivenSource, files = FILES) {
  const { answer, pointsWithSourceNotFound } = checkedPassing(answerWithSources([given]), files);
  expect(answer.decided.map(({ source }) => source)).toEqual([shown]);
  return expect(pointsWithSourceNotFound);
}

describe("a source that is real", () => {
  it.each([
    ["another line than the one given", { line: 40 }],
    ["a line that was not given", {}],
  ])("is shown on the line where its words begin: %s", (_, line) => {
    const source = { kind: "code", path: "src/export.ts", quote: "function writeOrders()" } as const;
    expectSource({ ...source, ...line }, { ...source, line: 4 }).toEqual([]);
  });

  it("is found when its quote crosses the end of a line, on the line where the quote begins", () => {
    const code = { kind: "code", path: "src/export.ts", quote: 'return rows .join(",");' } as const;
    expectSource({ ...code, line: 6 }, { ...code, line: 5 }).toEqual([]);
    const rule = { kind: "rule", path: "AGENTS.md" } as const;
    expectSource(
      { ...rule, quote: "file ends\n  with a line" },
      { ...rule, quote: "file ends with a line", line: 3 },
    ).toEqual([]);
  });

  it("is found on the first line of a file, and on the first of the lines that hold its words", () => {
    const files = new Map([["notes.md", "one same line\nanother\none same line"]]);
    const source = { kind: "rule", path: "notes.md", quote: "one same line" } as const;
    expectSource({ ...source, line: 3 }, { ...source, line: 1 }, files).toEqual([]);
  });
});

describe("a source that is not real", () => {
  it("is a judgment when the quoted line is in another file than the one named", () => {
    expectSource(
      { kind: "code", path: "AGENTS.md", line: 4, quote: "function writeOrders()" },
      JUDGMENT,
    ).toEqual(["d1"]);
    expectSource({ kind: "rule", path: "src/export.ts", quote: "Every file ends" }, JUDGMENT).toEqual(["d1"]);
  });

  it.each(["src/missing.ts", "./src/export.ts", " src/export.ts", "constructor", "__proto__", "size"])(
    "is a judgment when its path, as it was written, is none of the files: %s",
    (path) => {
      expectSource({ kind: "code", path, line: 4, quote: "function writeOrders()" }, JUDGMENT).toEqual([
        "d1",
      ]);
    },
  );

  it("makes a judgment of a quote just under the least length, and keeps one exactly on it", () => {
    const words = "abcdefghijklmnopqrstuvwxyz";
    const files = new Map([["words.txt", words]]);
    const source = { kind: "code", path: "words.txt", line: 1 } as const;
    const onIt = { ...source, quote: words.slice(0, MIN_QUOTE_CHARS) };
    expectSource(onIt, { ...source, quote: "abcdefghijkl" }, files).toEqual([]);
    const under = { ...source, quote: words.slice(0, MIN_QUOTE_CHARS - 1) };
    expectSource(under, JUDGMENT, files).toEqual(["d1"]);
  });

  it("is named by the id of its point, which keeps its other fields, and a judgment that was given is not", () => {
    const real = { kind: "code", path: "src/export.ts", line: 4, quote: "function writeOrders()" } as const;
    const missing = {
      kind: "code",
      path: "src/missing.ts",
      line: 4,
      quote: "function writeOrders()",
    } as const;
    const given = answerWithSources([JUDGMENT, missing, real, missing]);
    const before = fittedInterviewAnswerFrom(given);
    const decided = [
      { id: "d1", source: JUDGMENT },
      { id: "d2", source: JUDGMENT },
      { id: "d3", source: real },
      { id: "d4", source: JUDGMENT },
    ].map((changed) => ({
      point: "Which separator the file has",
      taken: "The file has a comma between two fields",
      reason: "The other export of the project has one",
      change: "cheap",
      ...changed,
    }));
    expect(checkedPassing(given)).toEqual({
      kind: "passed",
      answer: { ...before, decided },
      pointsWithSourceNotFound: ["d2", "d4"],
      improvementsWithSourceNotFound: [],
      marketEntriesNotFound: 0,
      unitsWithManyPoints: [],
    });
  });
});

describe("a unit that takes much for granted", () => {
  it("marks a unit of seven points and not one of six, and refuses neither", () => {
    const points = ["d1", "d2", "d3", "d4", "d5", "d6", "d7"];
    const given = givenInterviewAnswer({
      behaviour: ["First", "Second", "Third"],
      decided: points.map(() => givenInterviewPoint({ source: JUDGMENT })),
      units: [
        givenInterviewUnit({
          name: "Read Orders",
          holds: ["b1", ...points.slice(0, MIN_POINTS_TO_MARK_UNIT)],
        }),
        givenInterviewUnit({
          name: "send-file",
          holds: ["b2", "b3", ...points.slice(0, MIN_POINTS_TO_MARK_UNIT - 1)],
        }),
      ],
    });
    const { answer, unitsWithManyPoints } = checkedPassing(given);
    expect(unitsWithManyPoints).toEqual(["Read Orders"]);
    expect(answer.units.map(({ holds }) => holds)).toEqual([
      ["b1", "d1", "d2", "d3", "d4", "d5", "d6", "d7"],
      ["b2", "b3", "d1", "d2", "d3", "d4", "d5", "d6"],
    ]);
  });
});

describe("an answer refused for its units", () => {
  it("says nothing of its sources, though the files would show one that is not real", () => {
    const source = { kind: "code", path: "src/missing.ts", quote: "function writeOrders()" } as const;
    const units = [givenInterviewUnit({ holds: ["b1", "d1"], after: ["nowhere"] })];
    const answer = fittedInterviewAnswerFrom(
      givenInterviewAnswer({ decided: [givenInterviewPoint({ source })], units }),
    );
    expect(checkInterviewAnswer({ answer, streams: [], files: FILES })).toEqual({
      kind: "refused",
      why: "The interview ended without the answer that was asked. What was wrong: units.0.after.0 (the unit export-orders comes after nowhere, and no unit of the answer or stream of the project has that name).",
    });
  });
});

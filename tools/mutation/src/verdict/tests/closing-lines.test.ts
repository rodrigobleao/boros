import { MAX_GATE_DETAIL_CHARS } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { MAX_CLOSING_CHARS, MAX_GROWN_CLOSING_CHARS, MAX_LIST_IN_SENTENCE_CHARS } from "../../constants.ts";
import type { Outcome } from "../../runs/outcome.ts";
import { found, noticed, outcome, SEED_GIVEN } from "../../testing/found.ts";
import { type Found, reportOf, verdictOf } from "../verdict.ts";

const WHAT_TO_DO =
  "For each one, make that change by hand, see the tests of its package still pass, and write the test that fails with it. Code that nothing needs is better removed. Only a line that no test can see go wrong may say so, in a comment of its own right above it: `// unobservable: `, the kind of line, and the reason, which a reviewer reads.";

const OPENING = "The mutation gate refused these lines of the change:";

const ONE_LEFT_OUT =
  "1 refused line is left out of the list below for want of room: the list further up in the output has all of them.";

const ADDED_BY_PNPM_AND_GITHUB =
  "\n[ELIFECYCLE] Command failed with exit code 1.\n##[error]Process completed with exit code 1.\n";

const CHARS_READ_OF_A_LOG_OF_GITHUB = 6_000;

function closingLinesOf(parts: Partial<Found>): string[] {
  const report = reportOf(verdictOf(found({ lines: parts.outcomes?.length ?? 0, ...parts })));
  return report.slice(report.lastIndexOf("Mutation: ")).split("\n");
}

function refusedLinesOf(parts: Partial<Found>): string[] {
  const lines = closingLinesOf(parts);
  expect(lines.filter((line) => line === OPENING)).toHaveLength(1);
  return lines.slice(lines.indexOf(OPENING) + 1);
}

function sentencesWhenAllUnnoticed(count: number): string[] {
  return [
    `Mutation: ${count} wrong changes were made to the lines of this change, one at a time, and a test noticed 0. Every one has to be noticed.`,
    SEED_GIVEN,
    `The work is refused: ${count} went unnoticed.`,
    WHAT_TO_DO,
  ];
}

const excusedAt = (line: number) => ({ file: "src/timer.ts", line, reason: "quiet: shown to nobody at all" });

describe("the refused lines at the end of the report", () => {
  it("come after the instruction, each on a line that starts with its place, in the order of the files", () => {
    const outcomes = [
      ...noticed(2),
      outcome("src/price.ts", 9, "`round();` left out"),
      outcome("src/price.ts", 12, "`total();` left out"),
      outcome("src/serve.ts", 3, "`listen();` left out"),
    ];
    expect(closingLinesOf({ outcomes })).toEqual([
      "Mutation: 5 wrong changes were made to the lines of this change, one at a time, and a test noticed 2. Every one has to be noticed.",
      SEED_GIVEN,
      "The work is refused: 3 went unnoticed.",
      WHAT_TO_DO,
      OPENING,
      "src/price.ts:9 `round();` left out",
      "src/price.ts:12 `total();` left out",
      "src/serve.ts:3 `listen();` left out",
    ]);
  });

  it("are one entry for two wrong changes on one line, which says both", () => {
    const outcomes = [
      outcome("src/price.ts", 9, "`a < b` taken as true"),
      outcome("src/price.ts", 9, "`a < b` taken as false"),
      outcome("src/serve.ts", 9, "`listen();` left out"),
    ];
    expect(refusedLinesOf({ outcomes })).toEqual([
      "src/price.ts:9 `a < b` taken as true; `a < b` taken as false",
      "src/serve.ts:9 `listen();` left out",
    ]);
  });

  it("say why no test could see what was done there, when none could", () => {
    const outcomes = [
      outcome("src/lazy.ts", 4, "`load();` left out", "unheld"),
      outcome("src/main.ts", 7, "`say();` left out", "unreached"),
    ];
    expect(refusedLinesOf({ outcomes, unheld: ["src/lazy.ts"] })).toEqual([
      "src/lazy.ts:4 `load();` left out, in a file whose tests pass even when it is broken at its top",
      "src/main.ts:7 `say();` left out, in code that no test of its package runs",
    ]);
  });

  it("name also a line that says no test can see it go wrong and names no kind, once when it went unnoticed too", () => {
    const outcomes = [
      ...noticed(1),
      outcome("src/serve.ts", 5, "`listen();` left out", "unjudged"),
      outcome("src/types.ts", 12, "`parse();` left out"),
    ];
    const unkinded = [2, 12].map((line) => ({
      file: "src/types.ts",
      line,
      reason: "only the types need it",
    }));
    const excused = [excusedAt(3), excusedAt(20)];
    expect(refusedLinesOf({ outcomes, unkinded, excused })).toEqual([
      "src/types.ts:2 says that no test can see it go wrong, and names no kind of line: only the types need it",
      "src/types.ts:12 `parse();` left out; says that no test can see it go wrong, and names no kind of line: only the types need it",
    ]);
  });

  it("name the excused lines when more are excused than may be, among the others in the order of the files", () => {
    const outcomes = [
      outcome("src/timer.ts", 12, "`wait();` left out"),
      outcome("src/zone.ts", 1, "`zone();` left out"),
    ];
    const tooMany =
      "is one of too many lines that say no test can see them go wrong: quiet: shown to nobody at all";
    expect(refusedLinesOf({ outcomes, excused: [excusedAt(3), excusedAt(20), excusedAt(21)] })).toEqual([
      `src/timer.ts:3 ${tooMany}`,
      "src/timer.ts:12 `wait();` left out",
      `src/timer.ts:20 ${tooMany}`,
      `src/timer.ts:21 ${tooMany}`,
      "src/zone.ts:1 `zone();` left out",
    ]);
  });

  it("are not there when the refusal is about no line, or when the work passes", () => {
    const aboutNoLine = closingLinesOf({ outcomes: noticed(2), notTried: 4 });
    expect(aboutNoLine).not.toContain(OPENING);
    expect(aboutNoLine.at(-1)).toBe(
      "The work is refused: 4 wrong changes that the change offers were not tried, and none may be. Split the change into smaller ones, or try it with a larger --most.",
    );
    expect(closingLinesOf({ outcomes: noticed(3), excused: [excusedAt(1), excusedAt(2)] })).toEqual([
      "Mutation: 3 wrong changes were made to the lines of this change, one at a time, and a test noticed every one. 2 lines say that no test can see them go wrong.",
      SEED_GIVEN,
    ]);
  });
});

describe("the room of the closing lines", () => {
  const first = outcome("src/a.ts", 1, "`a();` left out");
  const third = outcome("src/c.ts", 3, "`c();` left out");

  function closingWith(outcomes: readonly Outcome[]): string {
    return closingLinesOf({ outcomes }).join("\n");
  }

  function fillingUpTo(chars: number, lines: readonly string[]): string {
    return "x".repeat(chars - lines.join("\n").length);
  }

  it("holds every description that fits to the last character, and the last one goes when one is too long", () => {
    const told = [
      ...sentencesWhenAllUnnoticed(3),
      OPENING,
      "src/a.ts:1 `a();` left out",
      "src/b.ts:2 `b();`",
    ];
    const filling = fillingUpTo(MAX_CLOSING_CHARS, [...told, "src/c.ts:3 "]);
    const second = outcome("src/b.ts", 2, "`b();`");

    const exact = closingWith([first, second, outcome("src/c.ts", 3, filling)]);
    expect(exact).toBe([...told, `src/c.ts:3 ${filling}`].join("\n"));
    expect(exact).toHaveLength(MAX_CLOSING_CHARS);

    const over = closingWith([first, second, outcome("src/c.ts", 3, `${filling}x`)]);
    expect(over).toBe([...told, "src/c.ts:3"].join("\n"));
  });

  it("takes descriptions from the last lines first, also a short one after one that is too long", () => {
    const second = outcome("src/b.ts", 2, "x".repeat(MAX_CLOSING_CHARS));
    expect(refusedLinesOf({ outcomes: [first, second, third] })).toEqual([
      "src/a.ts:1 `a();` left out",
      "src/b.ts:2",
      "src/c.ts:3",
    ]);
  });

  it("holds places alone when they fit to the last character, and grows when they are one too long", () => {
    const sentences = [...sentencesWhenAllUnnoticed(2), OPENING];
    const filling = fillingUpTo(MAX_CLOSING_CHARS, [...sentences, "src/a.ts:1", "src/b.ts:2"]);

    const exact = closingWith([first, outcome(`src/b${filling}.ts`, 2, "`b();` left out")]);
    expect(exact).toBe([...sentences, "src/a.ts:1", `src/b${filling}.ts:2`].join("\n"));
    expect(exact).toHaveLength(MAX_CLOSING_CHARS);

    const over = closingWith([first, outcome(`src/b${filling}x.ts`, 2, "`b();` left out")]);
    expect(over).toBe(
      [...sentences, "src/a.ts:1 `a();` left out", `src/b${filling}x.ts:2 \`b();\` left out`].join("\n"),
    );
  });

  it("grows until the places alone fit to the last character, and then leaves one out and says so", () => {
    const sentences = sentencesWhenAllUnnoticed(3);
    const long = `src/b${"x".repeat(2_000)}.ts`;
    const second = outcome(long, 2, "`b();` left out");
    const filling = fillingUpTo(MAX_GROWN_CLOSING_CHARS, [
      ...sentences,
      OPENING,
      "src/a.ts:1",
      `${long}:2`,
      "src/c.ts:3",
    ]);

    const exact = closingWith([first, second, outcome(`src/c${filling}.ts`, 3, "`c();` left out")]);
    expect(exact).toBe([...sentences, OPENING, "src/a.ts:1", `${long}:2`, `src/c${filling}.ts:3`].join("\n"));
    expect(exact).toHaveLength(MAX_GROWN_CLOSING_CHARS);

    const over = closingWith([first, second, outcome(`src/c${filling}x.ts`, 3, "`c();` left out")]);
    expect(over).toBe(
      [...sentences, ONE_LEFT_OUT, OPENING, "src/a.ts:1 `a();` left out", `${long}:2 \`b();\` left out`].join(
        "\n",
      ),
    );
  });

  it("holds one place whole even when that place alone is longer than the room", () => {
    const longest = `src/a${"x".repeat(MAX_GROWN_CLOSING_CHARS)}.ts`;
    const outcomes = [outcome(longest, 1, "`a();` left out"), third];
    expect(closingLinesOf({ outcomes }).slice(-3)).toEqual([ONE_LEFT_OUT, OPENING, `${longest}:1`]);
  });
});

describe("the closing lines of a large refusal", () => {
  const manyAcrossFiles = (count: number): Outcome[] =>
    Array.from({ length: count }, (_, index) =>
      outcome(
        `src/file-${index % 7}.ts`,
        10 + index,
        `\`const value = callWithALongName(${index});\` left out`,
      ),
    );

  it("fit whole in what a gate of boros keeps, while every refused line fits there as its place", () => {
    const outcomes = manyAcrossFiles(50);
    const lines = closingLinesOf({ outcomes });
    expect(`${lines.join("\n")}\n`.length).toBeLessThanOrEqual(MAX_GATE_DETAIL_CHARS);
    const places = lines.slice(lines.indexOf(OPENING) + 1).map((line) => line.split(" ")[0]);
    expect(places.toSorted()).toEqual(
      outcomes.map(({ mutant }) => `${mutant.file}:${mutant.line}`).toSorted(),
    );
  });

  it("fit in what is read of a log of GitHub with what comes after them there, however many lines are refused", () => {
    const lines = closingLinesOf({ outcomes: manyAcrossFiles(900) });
    const told = lines.slice(lines.indexOf(OPENING) + 1);
    expect(`${lines.join("\n")}${ADDED_BY_PNPM_AND_GITHUB}`.length).toBeLessThanOrEqual(
      CHARS_READ_OF_A_LOG_OF_GITHUB,
    );
    expect(told.length).toBeGreaterThan(200);
    for (const line of told) expect(line).toMatch(/^src\/file-\d\.ts:\d+(?: `.+` left out)?$/);
    expect(lines[lines.indexOf(OPENING) - 1]).toBe(
      `${900 - told.length} refused lines are left out of the list below for want of room: the list further up in the output has all of them.`,
    );
  });
});

describe("a list of names in a sentence of the closing lines", () => {
  const lastSentenceNaming = (notRun: readonly string[]) =>
    closingLinesOf({ outcomes: noticed(1), notRun }).at(-1);
  const OPENING_OF_SENTENCE =
    "2 test files were not run, since mutation.json names what cannot pass inside a run. The forge runs what was left out: ";

  it("is whole when it fits to the last character", () => {
    const second = `${"b".repeat(MAX_LIST_IN_SENTENCE_CHARS - "a.test.ts, .test.ts".length)}.test.ts`;
    expect(`a.test.ts, ${second}`).toHaveLength(MAX_LIST_IN_SENTENCE_CHARS);
    expect(lastSentenceNaming(["a.test.ts", second])).toBe(`${OPENING_OF_SENTENCE}a.test.ts, ${second}`);
  });

  it("is cut where a name ends when it is one character too long", () => {
    const second = `${"b".repeat(MAX_LIST_IN_SENTENCE_CHARS + 1 - "a.test.ts, .test.ts".length)}.test.ts`;
    expect(lastSentenceNaming(["a.test.ts", second])).toBe(`${OPENING_OF_SENTENCE}a.test.ts, ...`);
  });
});

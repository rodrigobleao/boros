import { readFileSync } from "node:fs";
import { join } from "node:path";
import { found, outcome } from "@boros/mutation/testing/found.ts";
import { type Found, reportOf, verdictOf } from "@boros/mutation/verdict/verdict.ts";
import { describe, expect, it } from "vitest";
import { REPOSITORY_ROOT } from "../../testing/verify-workflow.ts";

const WORDS_THAT_BOROS_READS_PATH = "packages/application/src/reports/tests-left-out-by-mutation.ts";

const ONE = ["src/serve.test.ts"];
const TWO = ["src/serve.test.ts", "src/watch.test.ts"];

const failing = (files: readonly string[]): Partial<Found> => ({
  failing: files.map((file) => ({ kind: "failing", file, output: "AssertionError" })),
});
const notRun = (files: readonly string[]): Partial<Found> => ({ notRun: files });

function linesOfRefusalWith(leftOut: Partial<Found>): string[] {
  const outcomes = [outcome("src/price.ts", 3, "`round();` left out")];
  return reportOf(verdictOf(found({ outcomes, lines: 1, ...leftOut }))).split("\n");
}

describe("the words with which the mutation gate names the test files that it left out", () => {
  it.each([
    ["one that fails with the code as it is", ONE, failing(ONE)],
    ["two that fail with the code as it is", TWO, failing(TWO)],
    ["one that was not run", ONE, notRun(ONE)],
    ["two that were not run", TWO, notRun(TWO)],
  ])("are the ones that boros reads, and name them nowhere else, for %s", (_which, files, leftOut) => {
    const wordsThatBorosReads = readFileSync(join(REPOSITORY_ROOT, WORDS_THAT_BOROS_READS_PATH), "utf8");
    const lines = linesOfRefusalWith(leftOut);
    const placeOfHeading = lines.findIndex((line) => files.includes(line)) - 1;
    const heading = lines[placeOfHeading];
    const sentence = lines.findLast((line) => files.some((file) => line.includes(file))) ?? "";
    const [start, end] = [`${files.length} `, ` ${files.join(", ")}`];
    const wordsOfSentence = sentence.slice(start.length, -end.length);

    expect(lines.slice(placeOfHeading, placeOfHeading + files.length + 2)).toEqual([heading, ...files, ""]);
    expect(wordsThatBorosReads).toContain(`\n  "${heading}",\n`);
    expect(sentence).toBe(`${start}${wordsOfSentence}${end}`);
    expect(wordsThatBorosReads).toContain(`\n  "${wordsOfSentence}",\n`);
    expect(lines.filter((line) => files.some((file) => line.includes(file)))).toEqual([...files, sentence]);
  });
});

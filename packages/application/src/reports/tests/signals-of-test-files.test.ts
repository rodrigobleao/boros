import { LINE_THAT_OPENS_REFUSED_LINES } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { WHAT_THE_MUTATION_TOOL_SAYS_TO_DO } from "../../testing/mutation-outputs.ts";
import { historyToldBy, SINCE, signalsOfKind, UNTIL } from "../../testing/signals.ts";
import { refused } from "../../testing/stored.ts";
import { FEWEST_STREAMS_REFUSED } from "../signals-of-test-files.ts";

const PATH = "packages/shop/src/books.test.ts";
const OTHER = "packages/shop/src/maps.spec.tsx";
const STREAMS = ["books", "maps", "notes"];

const askedAgain = (detail: string) => ({ ...refused("tests", detail), type: "GatesAskedAgain" });
const couldNotRun = (detail: string) => ({ ...refused("tests", detail), type: "GatesCouldNotRun" });

const filesIn = (...histories: ReturnType<typeof historyToldBy>[]) =>
  signalsOfKind("refused_test_file", histories);

const printedInEach = (streams: readonly string[], detail: string, instant = SINCE) =>
  streams.map((id) => historyToldBy(id, [[instant, refused("tests", detail), "boros"]]));

const file = (path: string, named: string[] = STREAMS) => ({
  kind: "refused_test_file",
  streams: { count: named.length, named },
  path,
});

describe("one test file refused in several streams", () => {
  it("is told when so many streams were refused for it, and not when one fewer was", () => {
    expect(FEWEST_STREAMS_REFUSED).toBe(3);
    expect(filesIn(...printedInEach(STREAMS, `FAIL ${PATH}`))).toStrictEqual([file(PATH)]);
    expect(filesIn(...printedInEach(STREAMS.slice(1), `FAIL ${PATH}`))).toEqual([]);
  });

  it("counts a stream once, however often it was refused", () => {
    const books = historyToldBy("books", [
      [SINCE, refused("tests", `FAIL ${PATH}\nFAIL ${PATH}`)],
      [SINCE + 1, refused("tests", PATH)],
    ]);
    expect(filesIn(books, ...printedInEach(["maps"], PATH))).toEqual([]);
  });

  it("counts a refusal that was asked again, and no round that could not run", () => {
    const [books = [], maps = []] = printedInEach(["books", "maps"], PATH);
    const again = historyToldBy("notes", [[SINCE, askedAgain(PATH), "boros"]]);
    const unable = historyToldBy("notes", [[SINCE, couldNotRun(PATH), "boros"]]);
    expect(filesIn(books, maps, again)).toStrictEqual([file(PATH)]);
    expect(filesIn(books, maps, unable)).toEqual([]);
  });

  it("counts what was printed at either end of the days and nothing a millisecond outside", () => {
    const [books = [], maps = []] = printedInEach(["books", "maps"], PATH);
    for (const [at, count] of [
      [SINCE - 1, 0],
      [SINCE, 1],
      [UNTIL, 1],
      [UNTIL + 1, 0],
    ] as const) {
      expect(filesIn(books, maps, ...printedInEach(["notes"], PATH, at))).toHaveLength(count);
    }
  });

  it.each([
    [
      "with colors, also inside the path",
      `\u001b[41m\u001b[1;38:5:9m FAIL \u001b[0m packages/shop/src/\u001b[1mbooks.test.ts\u001b[22m`,
    ],
    ["with a line and a column", `at ${PATH}:12:5`],
    ["with a line and a column in brackets", `${PATH}(12,5): error`],
    ["in round brackets", `at buy (${PATH}:12:5)`],
    ["in an annotation", `::error file=${PATH},line=3`],
    ["in quotes", `"${PATH}" '${PATH}' \`${PATH}\``],
    ["in marks of a shell", `<${PATH}>|${PATH};`],
    ["at the end of a sentence", `It failed in ${PATH}.`],
  ])("is found %s", (_how, detail) => {
    expect(filesIn(...printedInEach(STREAMS, detail))).toStrictEqual([file(PATH)]);
  });

  it.each(["src/books.spec.js", "books.test.ts", "/ws/pages/[id].test.tsx", "tests/café.test.ts.snap"])(
    "is any whose name says it, as %s",
    (path) => {
      expect(filesIn(...printedInEach(STREAMS, `FAIL ${path} > sells`))).toStrictEqual([file(path)]);
    },
  );

  it.each([
    "src/books.ts",
    "src/books.test.d/shelf.ts",
    "src/latest.ts",
    "src/.test.ts",
    "src/**/*.test.ts",
    "src/books.test.",
    "src/bookstest.ts",
    "src/books.testing.ts",
  ])("is not %s", (path) => {
    expect(filesIn(...printedInEach(STREAMS, `FAIL ${path}`))).toEqual([]);
  });

  it("comes first when it refused the most streams, and names them as they were refused", () => {
    const other = "src/maps.test.ts";
    const late = printedInEach(["late"], other, SINCE + 2);
    const both = printedInEach(STREAMS, `${PATH} ${other}`, SINCE + 1);
    expect(filesIn(...late, ...both)).toStrictEqual([file(other, [...STREAMS, "late"]), file(PATH)]);
  });
});

const ONE_FAILS_ANYWAY = `1 test file fails with the code as it is, and could notice nothing: ${PATH}`;
const TWO_FAIL_ANYWAY = `2 test files fail with the code as it is, and could notice nothing: ${PATH}, ${OTHER}`;
const ONE_NOT_RUN = `1 test file was not run, since mutation.json names what cannot pass inside a run. The forge runs what was left out: ${PATH}`;
const MANY_NOT_RUN = `12 test files were not run, since mutation.json names what cannot pass inside a run. The forge runs what was left out: ${PATH}, ${OTHER}, ...`;

const closingLinesWith = (...sentences: string[]) =>
  [
    "Mutation: 5 wrong changes were made to the lines of this change, one at a time, and a test noticed 4. Every one has to be noticed.",
    "Every test run was given the same seed: `BOROS_MUTATION_SEED=1`.",
    ...sentences,
    "The work is refused: 1 went unnoticed.",
    WHAT_THE_MUTATION_TOOL_SAYS_TO_DO,
    LINE_THAT_OPENS_REFUSED_LINES,
    "packages/shop/src/books.ts:9 `round();` left out",
  ].join("\n");

const FULL_LISTS = [
  "These test files fail with the code as it is. They were left out, and can notice nothing:",
  PATH,
  OTHER,
  "",
  "These test files cannot pass inside a run. They were not run here, and the forge runs them:",
  "packages/shop/src/notes.test.ts",
  "packages/shop/src/shelf.test.ts",
  "",
  "Every wrong change that no test noticed:",
  "packages/shop/src/books.ts:9 `round();` left out",
  "",
].join("\n");

const SHARDS_THAT_REFUSED = [
  "The mutation gate refused this change in these of its 16 shards: 1 3.",
  "",
  "Shard 1 of 16:",
  closingLinesWith(TWO_FAIL_ANYWAY),
  "",
  "Shard 3 of 16:",
  closingLinesWith(ONE_FAILS_ANYWAY, MANY_NOT_RUN),
].join("\n");

const IN_COLORS = closingLinesWith(
  `\u001b[33m2 test files \u001b[1mfail\u001b[22m with the code as it is, and could notice nothing:\u001b[39m \u001b[36m${PATH}\u001b[39m, packages/shop/src/\u001b[1mmaps.spec.tsx\u001b[22m`,
);

const CUT_START = "[the start of the output is not shown]";

describe("a test file that the mutation gate left out", () => {
  it.each([
    ["the closing line of one that fails with the code as it is", closingLinesWith(ONE_FAILS_ANYWAY)],
    ["the closing line of two that fail with the code as it is", closingLinesWith(TWO_FAIL_ANYWAY)],
    ["the closing line of one that was not run", closingLinesWith(ONE_NOT_RUN)],
    ["the closing line of more than it names that were not run", closingLinesWith(MANY_NOT_RUN)],
    ["both closing lines", closingLinesWith(TWO_FAIL_ANYWAY, MANY_NOT_RUN)],
    ["a closing line in colors", IN_COLORS],
    ["lists whose lines end as on Windows", FULL_LISTS.replaceAll("\n", "\r\n")],
    ["the lists above the closing lines", `${FULL_LISTS}\n${closingLinesWith(TWO_FAIL_ANYWAY)}`],
    ["the closing lines of several shards", SHARDS_THAT_REFUSED],
    ["a line whose end was cut off", `${CUT_START}\n${TWO_FAIL_ANYWAY.slice(0, -"ps.spec.tsx".length)}`],
  ])("counts for no stream when it is named in %s", (_where, detail) => {
    expect(filesIn(...printedInEach(STREAMS, detail))).toEqual([]);
  });

  it("counts for no stream wherever a terminal wrapped the names", () => {
    const startOfNames = TWO_FAIL_ANYWAY.indexOf(PATH);
    for (let at = startOfNames; at <= TWO_FAIL_ANYWAY.length; at++) {
      const wrapped = `${TWO_FAIL_ANYWAY.slice(0, at)}\n${TWO_FAIL_ANYWAY.slice(at)}`;
      expect(filesIn(...printedInEach(STREAMS, closingLinesWith(wrapped))), wrapped).toEqual([]);
    }
  });

  it("counts for the one stream whose refusal says that it failed too, and for none of the others", () => {
    const left = closingLinesWith(ONE_FAILS_ANYWAY);
    const both = printedInEach(["books"], `${left}\nFAIL ${PATH} > sells`);
    const onlyLeftOut = printedInEach(["maps", "notes"], left, SINCE + 1);
    const failed = printedInEach(["late", "later"], `FAIL ${PATH}`, SINCE + 2);
    expect(filesIn(...both, ...onlyLeftOut)).toEqual([]);
    expect(filesIn(...both, ...onlyLeftOut, ...failed)).toStrictEqual([
      file(PATH, ["books", "late", "later"]),
    ]);
  });

  it.each([
    ["before the closing line", `FAIL ${PATH}\n${ONE_FAILS_ANYWAY}`],
    ["alone on the line after a closing line", `${ONE_FAILS_ANYWAY}\n${PATH}`],
    ["alone on the line after a name of a module", `${ONE_FAILS_ANYWAY.replace(/ts$/, "mts")}\n${PATH}`],
    ["alone on the line after names that go on", `${MANY_NOT_RUN}\n${PATH}`],
    ["after a closing line whose end was cut off", `${ONE_FAILS_ANYWAY.slice(0, -4)}\nFAIL ${PATH}`],
    ["after the lists", `${FULL_LISTS}\n${PATH}`],
  ])("counts when it is also named as one that failed, %s", (_where, detail) => {
    expect(filesIn(...printedInEach(STREAMS, detail))).toStrictEqual([file(PATH)]);
  });

  it("counts as any other when the start of the line that names it was cut off, which tells nothing apart", () => {
    for (const sentence of [ONE_FAILS_ANYWAY, ONE_NOT_RUN]) {
      for (let cut = 1; cut <= sentence.indexOf(PATH); cut++) {
        const detail = `${CUT_START}\n${sentence.slice(cut)}\nThe work is refused: 1 went unnoticed.`;
        expect(filesIn(...printedInEach(STREAMS, detail)), detail).toStrictEqual([file(PATH)]);
      }
    }
  });

  it.each([
    `1 test file fails with the code as it was before: ${PATH}`,
    `2 test files fail with the code as it was before: ${PATH}`,
    `1 test file was not run, since mutation.json names what cannot pass twice: ${PATH}`,
    `2 test files were not run, since mutation.json names what cannot pass twice: ${PATH}`,
    `These test files fail with the code as it was:\n${PATH}`,
  ])("counts as any other in words that are not those of that gate: %s", (detail) => {
    expect(filesIn(...printedInEach(STREAMS, detail))).toStrictEqual([file(PATH)]);
  });
});

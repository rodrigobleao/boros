import { describe, expect, it } from "vitest";
import { historyToldBy, SINCE, signalsOfKind, UNTIL } from "../../testing/signals.ts";
import { refused } from "../../testing/stored.ts";
import { FEWEST_STREAMS_REFUSED } from "../signals-of-test-files.ts";

const PATH = "packages/shop/src/books.test.ts";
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

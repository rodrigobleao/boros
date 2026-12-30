import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VARIABLE_OF_WRONG_CHANGES } from "@boros/kernel";
import { afterAll, describe, expect, it, vi } from "vitest";
import { SEED_GIVEN } from "../testing/found.ts";
import { runMutationTool } from "../testing/mutation-tool.ts";
import { MARKS_OF_A_RUN } from "../testing/served.ts";
import { makeBare, PRICE, PRICE_TEST } from "../testing/shop.ts";

vi.setConfig({ testTimeout: 120_000 });

const folder = mkdtempSync(join(tmpdir(), "boros-again-cli-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const CODE = `export const SAID = "one; two";
export function never(): string {
  return "never";
}
`;
const CUT_TO_END = 'the text "one; two" cut to "two"';
const CUT_TO_START = 'the text "one; two" cut to "one;"';
const NEVER = 'the text "never" emptied';
const UNREACHED = ", in code that no test of its package runs";

const OTHER_TEST = "packages/shop/src/other.test.ts";
const FAR_TEST = "packages/far/src/far.test.ts";
const HELPER = "packages/shop/src/testing/helper.ts";

const HOLDS_FIRST_WORD = 'expect(SAID.startsWith("one")).toBe(true);';
const HOLDS_LAST_WORD = 'expect(SAID.endsWith("two")).toBe(true);';
const HOLDS_NEVER = 'expect(never()).toBe("never");';
const RUNS_NEVER = "never();";
const FAILS = "expect(SAID).toBe('something else');";

let projects = 0;

type Asked = {
  readonly wrong?: string;
  readonly line?: number;
  readonly holds?: string;
  readonly otherHolds?: string;
  readonly changedPaths?: readonly string[];
  readonly options?: readonly string[];
  readonly variables?: Readonly<Record<string, string>>;
};

function tryAgain({
  wrong = CUT_TO_END,
  line = 1,
  holds = HOLDS_FIRST_WORD,
  otherHolds = FAILS,
  changedPaths = [PRICE_TEST],
  options = [],
  variables = {},
}: Asked) {
  const root = join(folder, `project-${++projects}`);
  const starts = join(folder, `starts-${projects}`);
  const outcomes = join(folder, `outcomes-${projects}.json`);
  const testFile = (path: string, body: string) => `import { appendFileSync } from "node:fs";
import { expect, it } from "vitest";
import { never, SAID } from "../../shop/src/price.ts";
appendFileSync(${JSON.stringify(starts)}, ${JSON.stringify(`${path}\n`)});
it("says it", () => { expect([typeof never, typeof SAID]).toEqual(["function", "string"]); ${body} });
`;
  makeBare(root, {
    "mutation.json": JSON.stringify({ notInARun: [OTHER_TEST] }),
    "packages/far/package.json": '{ "name": "far", "private": true, "type": "module" }\n',
    [PRICE]: CODE,
    [PRICE_TEST]: testFile(PRICE_TEST, holds),
    [OTHER_TEST]: testFile(OTHER_TEST, otherHolds),
    [FAR_TEST]: testFile(FAR_TEST, HOLDS_FIRST_WORD),
  });
  const ended = runMutationTool(
    ["--again", "--root", root, "--copies", "1", "--outcomes", outcomes, ...options],
    {
      [VARIABLE_OF_WRONG_CHANGES]: JSON.stringify({
        refusedLines: [{ path: PRICE, line, wrong }],
        changedPaths,
      }),
      ...variables,
    },
  );
  const written: unknown = existsSync(outcomes) ? JSON.parse(readFileSync(outcomes, "utf8")) : "no file";
  const started = existsSync(starts) ? readFileSync(starts, "utf8").trimEnd().split("\n") : [];
  return { ...ended, written, started };
}

describe("the mutation tool asked to make named wrong changes again", () => {
  it("makes only the one that the refusal names, against the named test alone, and passes when it is noticed", () => {
    const { status, printed, written, started } = tryAgain({
      changedPaths: [HELPER, PRICE_TEST, PRICE_TEST],
      variables: { BOROS_PATCH: join(folder, "no-such.patch") },
    });
    expect(printed.split("\n")).toEqual([
      "Mutation: 1 wrong change to try again, against 1 test file alone.",
      "Running the tests of the packages on the code as it is, in 1 copy, to see which code each one runs.",
      "Mutation: 1 wrong change was made to the lines of this change, one at a time, and a test noticed every one.",
      SEED_GIVEN,
      "",
    ]);
    expect(status).toBe(0);
    expect(written).toEqual([{ file: PRICE, line: 1, shown: CUT_TO_END, result: "noticed" }]);
    expect(started).toEqual([PRICE_TEST, PRICE_TEST]);
  });

  it("refuses when one of them is not noticed, and names it", () => {
    const { status, printed, written } = tryAgain({ wrong: `${CUT_TO_END}; ${CUT_TO_START}` });
    expect(status).toBe(1);
    expect(printed).toContain(" as it is, in 1 copy, to see ");
    expect(printed.trimEnd().split("\n").slice(-2)).toEqual([
      "The mutation gate refused these lines of the change:",
      `${PRICE}:1 ${CUT_TO_START}`,
    ]);
    expect(written).toEqual([
      { file: PRICE, line: 1, shown: CUT_TO_END, result: "noticed" },
      { file: PRICE, line: 1, shown: CUT_TO_START, result: "unnoticed" },
    ]);
  });

  it("asks every named test, each of which may notice another one", () => {
    const { status, printed, started } = tryAgain({
      wrong: `${CUT_TO_END}; ${CUT_TO_START}`,
      otherHolds: HOLDS_LAST_WORD,
      changedPaths: [PRICE_TEST, OTHER_TEST],
    });
    expect(status).toBe(0);
    expect(printed.split("\n")[0]).toBe(
      "Mutation: 2 wrong changes to try again, against 2 test files alone.",
    );
    expect(new Set(started)).toEqual(new Set([PRICE_TEST, OTHER_TEST]));
  });

  it.each([
    ["passes when a named test now runs and holds it", HOLDS_NEVER, 0, "noticed"],
    ["refuses when a named test now runs it and holds nothing", RUNS_NEVER, 1, "unnoticed"],
    ["refuses when no named test runs it still", HOLDS_FIRST_WORD, 1, "unreached"],
  ])("reads the words added for code that no test ran, and %s", (_, holds, status, result) => {
    const ended = tryAgain({ wrong: `${NEVER}${UNREACHED}`, line: 3, holds });
    expect(ended.written).toEqual([{ file: PRICE, line: 3, shown: NEVER, result }]);
    expect(ended.status).toBe(status);
  });

  it("does not count what a test of another package notices, as in every round", () => {
    expect(tryAgain({ changedPaths: [FAR_TEST] })).toMatchObject({ status: 1, started: [FAR_TEST] });
  });

  it.each<[string, Asked, string]>([
    [
      "a named test fails with the code as it is",
      { changedPaths: [PRICE_TEST, OTHER_TEST] },
      `These named test files fail with the code as it is: ${OTHER_TEST}`,
    ],
    [
      "a named test may not run inside a run",
      { changedPaths: [PRICE_TEST, OTHER_TEST], variables: MARKS_OF_A_RUN },
      `These named test files may not run here, since mutation.json names what cannot pass inside a run: ${OTHER_TEST}`,
    ],
    [
      "named tests are not there",
      { changedPaths: [PRICE_TEST, "gone.test.ts", "lost.test.ts"] },
      "These named test files are not in the project: gone.test.ts, lost.test.ts",
    ],
    [
      "no named path is a test",
      { changedPaths: [HELPER] },
      "None of the changed paths is a test of this project, so nothing could notice anything.",
    ],
    [
      "a part of the words is no wrong change of the line",
      { wrong: `${CUT_TO_END}; ${NEVER}` },
      `What the refusal says of ${PRICE}:1 holds a part that is no wrong change of that line as it is now: ${CUT_TO_END}; ${NEVER}`,
    ],
    ["a line is not in the code", { line: 99 }, `${PRICE}:99 is not in the code: that file ends at line 5.`],
    [
      "the list is no JSON",
      { variables: { [VARIABLE_OF_WRONG_CHANGES]: "" } },
      "The variable BOROS_WRONG_CHANGES does not hold JSON. SyntaxError: Unexpected end of JSON input",
    ],
    [
      "it is given with an option that names other work",
      { options: ["--since", "main"] },
      "--again tries only the wrong changes that the variable BOROS_WRONG_CHANGES names, so it does not go with --since.",
    ],
  ])("tells nothing, says why and writes no outcomes when %s", (_, asked, sentence) => {
    const { status, printed, written } = tryAgain(asked);
    expect(printed.slice(printed.lastIndexOf("Mutation: "))).toBe(
      `Mutation: nothing can be told. ${sentence}\n`,
    );
    expect(status).toBe(2);
    expect(written).toBe("no file");
  });

  it("is explained in what the tool says of how it is used", () => {
    const { usage } = runMutationTool([]);
    expect(usage).toContain("\n                     [--again]\n");
    expect(usage).toContain(`
--again makes only the wrong changes that a refusal named, against named test files alone. It reads
both from the variable BOROS_WRONG_CHANGES, as JSON:
{"refusedLines":[{"path":"...","line":1,"wrong":"..."}],"changedPaths":["..."]}
Of the changed paths it runs the ones that are tests, first on the code as it is. It ends with 0
when each wrong change is noticed, with 1 when one is not, and with 2, saying why, when it cannot
tell. It does not go with --since, --patch, --shard, --prepare, --prepared or --needed-of.
`);
  });
});

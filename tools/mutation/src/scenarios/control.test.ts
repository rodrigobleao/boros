import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { Preparation, Round } from "../runs/outcome.ts";
import { tryAll, type Ways } from "../shards/round.ts";
import { changedLines } from "../shared/patch.ts";
import { settingsOf } from "../shared/settings.ts";
import { LINE_WITH_TIME_OF_BREAKING } from "../testing/mutation-tool.ts";
import { addingAll, makeBare, namesCode, namesTest, PRICE, PRICE_TEST } from "../testing/shop.ts";
import { offeredIn } from "../verdict/offer.ts";

vi.setConfig({ testTimeout: 120_000 });

const folder = mkdtempSync(join(tmpdir(), "boros-control-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const OTHER = "packages/shop/src/other.ts";

let projects = 0;

async function roundOf(
  files: Readonly<Record<string, string>>,
  tried: readonly string[],
  more: Partial<Ways> = {},
) {
  const root = join(folder, `bare-${++projects}`);
  makeBare(root, files);
  const settings = settingsOf(root);
  const patch = tried.map((file) => addingAll(file, files[file] ?? "")).join("");
  const { targets } = offeredIn(root, changedLines(patch), settings);
  const said: string[] = [];
  const patience = { leastMs: 5_000, times: 4 };
  const round = await tryAll(root, targets, {
    say: (line) => said.push(line),
    patience,
    mostCopies: 1,
    settings,
    insideARun: false,
    ...more,
  });
  return { root, round, said };
}

function resultsOf(round: Round): Record<string, string> {
  return Object.fromEntries(
    round.outcomes.map(({ mutant, result }) => [`${mutant.file}:${mutant.line} ${mutant.shown}`, result]),
  );
}

const LAZY = `import { expect, it } from "vitest";
it("loads the names, whatever happens", async () => {
  const names = await import("./price.ts").catch(() => ({ NAME0: "name0" }));
  expect(names.NAME0).toBe("name0");
});
`;

const HELD = `${PRICE}:1 the text "name0" emptied`;
const LOOSE = `${PRICE}:2 the text "name1" emptied`;

describe("the control of a file before its wrong changes", () => {
  it("tries no wrong change to a file whose tests load it and pass when it is broken at its top, and names it", async () => {
    const { root, round, said } = await roundOf({ [PRICE]: namesCode(2), [PRICE_TEST]: LAZY }, [PRICE]);
    expect(round.unheld).toEqual([PRICE]);
    expect(resultsOf(round)).toEqual({ [HELD]: "unheld", [LOOSE]: "unheld" });
    expect(said).toContain(
      `No test fails when ${PRICE} is broken at its top: its wrong changes are not tried.`,
    );
    expect(said.filter((line) => line.startsWith("Not noticed: "))).toEqual([]);
    expect(readFileSync(join(root, PRICE), "utf8")).toBe(namesCode(2));
  });

  it("passes a file whose tests fail when it is broken at its top, and then tries it", async () => {
    const { round, said } = await roundOf({ [PRICE]: namesCode(2), [PRICE_TEST]: namesTest(1) }, [PRICE]);
    expect(round.unheld).toEqual([]);
    expect(resultsOf(round)).toEqual({ [HELD]: "noticed", [LOOSE]: "unnoticed" });
    expect(said.filter((line) => line.startsWith("No test fails"))).toEqual([]);
  });

  it("asks only the tests that load the file, so that a file that none loads is one that no test runs", async () => {
    const elsewhere = namesTest(1).replace("./price.ts", "./other.ts");
    const files = {
      [PRICE]: namesCode(2),
      [OTHER]: namesCode(1),
      "packages/shop/src/other.test.ts": elsewhere,
    };
    const { round } = await roundOf(files, [PRICE]);
    expect(round.unheld).toEqual([]);
    expect(resultsOf(round)).toEqual({ [HELD]: "unreached", [LOOSE]: "unreached" });
  });

  it("puts a file back as it was after its control, so that the tests of the next file to try in that copy can load it", async () => {
    const otherTest = `import { expect, it } from "vitest";
import { NAME0 } from "./other.ts";
import { NAME0 as PRICED } from "./price.ts";
it("holds the first name of each", () => { expect([NAME0, PRICED]).toEqual(["name0", "name0"]); });
`;
    const files = {
      [PRICE]: namesCode(1),
      [OTHER]: namesCode(2),
      [PRICE_TEST]: namesTest(1),
      "packages/shop/src/other.test.ts": otherTest,
    };
    const { round } = await roundOf(files, [OTHER, PRICE], { mostCopies: 2 });
    expect(round.unheld).toEqual([]);
    expect(resultsOf(round)).toEqual({
      [`${OTHER}:1 the text "name0" emptied`]: "noticed",
      [`${OTHER}:2 the text "name1" emptied`]: "unnoticed",
      [HELD]: "noticed",
    });
  });

  it("counts a wrong change as unnoticed when the nearest test and every other one that runs it let it through", async () => {
    const tests = { [PRICE_TEST]: namesTest(1), "packages/shop/src/again.test.ts": namesTest(1) };
    const { round, said } = await roundOf({ [PRICE]: namesCode(2), ...tests }, [PRICE]);
    expect(resultsOf(round)).toEqual({ [HELD]: "noticed", [LOOSE]: "unnoticed" });
    expect(said).toContain(`Not noticed: ${PRICE}:2 the text "name1" emptied`);
  });
});

const FIRST_IN_THE_LIST = "packages/shop/src/again.test.ts";
const QUICKEST = "packages/shop/src/far/quick.test.ts";

const MS_OF_TEST_FILES = { [FIRST_IN_THE_LIST]: 7_500, [QUICKEST]: 1_250, [PRICE_TEST]: 5_000 };
const ENOUGH_FOR_ANY_FILE = { leastMs: 60_000, times: 4 };
const FIVE_SECONDS_FOR_THE_QUICKEST = { leastMs: 1_000, times: 4 };

const PREPARATION: Preparation = Object.entries(MS_OF_TEST_FILES).map(([file, ms]) => ({
  kind: "passing",
  file,
  inPackage: "packages/shop",
  ms,
  reached: new Set([`${PRICE}:-1`]),
}));

const ON_THE_BROKEN_FILE = {
  fails: "(error) => { throw error; }",
  passes: '() => ({ NAME0: "name0" })',
  "never ends": "() => { while (true); }",
};

type OnTheBrokenFile = keyof typeof ON_THE_BROKEN_FILE;

function testThatTellsItsStarts(starts: string, testFile: string, onTheBrokenFile: OnTheBrokenFile) {
  const code = `./${relative(dirname(testFile), PRICE)}`;
  return `import { appendFileSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
const text = readFileSync(new URL("${code}", import.meta.url), "utf8");
const state = text.includes("broken at its top") ? "broken" : text.includes('""') ? "wrong" : "as it is";
appendFileSync(${JSON.stringify(starts)}, state + ": ${testFile}\\n");
const names = await import("${code}").catch(${ON_THE_BROKEN_FILE[onTheBrokenFile]});
it("holds the first name", () => { expect(names.NAME0).toBe("name0"); });
`;
}

let rounds = 0;

async function roundOfTestsThat(
  onTheBrokenFile: Readonly<Record<string, OnTheBrokenFile>>,
  { names = 1, patience = ENOUGH_FOR_ANY_FILE } = {},
) {
  const starts = join(folder, `starts-${++rounds}`);
  const tests = Object.entries(onTheBrokenFile).map(([testFile, does]) => [
    testFile,
    testThatTellsItsStarts(starts, testFile, does),
  ]);
  const files = { [PRICE]: namesCode(names), ...Object.fromEntries(tests) };
  const { round, said } = await roundOf(files, [PRICE], { patience, preparation: PREPARATION });
  return { round, said, started: readFileSync(starts, "utf8").trimEnd().split("\n") };
}

describe("the order of the test files that load a file broken at its top", () => {
  it("starts the quickest alone and no other when it fails, and the nearest first on a wrong change all the same", async () => {
    const { round, started } = await roundOfTestsThat({
      [FIRST_IN_THE_LIST]: "fails",
      [QUICKEST]: "fails",
      [PRICE_TEST]: "fails",
    });
    expect(started).toEqual([`broken: ${QUICKEST}`, `wrong: ${PRICE_TEST}`]);
    expect(round.unheld).toEqual([]);
    expect(resultsOf(round)).toEqual({ [HELD]: "noticed" });
  });

  it("starts the others when the quickest passes, and holds the file and tries it when one of them fails", async () => {
    const { round, started } = await roundOfTestsThat({
      [FIRST_IN_THE_LIST]: "fails",
      [QUICKEST]: "passes",
      [PRICE_TEST]: "passes",
    });
    expect(started[0]).toBe(`broken: ${QUICKEST}`);
    expect(started).toContain(`broken: ${FIRST_IN_THE_LIST}`);
    expect(started.filter((start) => start.endsWith(QUICKEST))).toHaveLength(1);
    expect(started.at(-1)).toBe(`wrong: ${PRICE_TEST}`);
    expect(round.unheld).toEqual([]);
    expect(resultsOf(round)).toEqual({ [HELD]: "noticed" });
  });

  it("starts each once when all pass, names the file as unheld and tries none of its wrong changes", async () => {
    const { round, said, started } = await roundOfTestsThat({
      [FIRST_IN_THE_LIST]: "passes",
      [QUICKEST]: "passes",
      [PRICE_TEST]: "passes",
    });
    expect(started[0]).toBe(`broken: ${QUICKEST}`);
    expect(started.toSorted()).toEqual([
      `broken: ${FIRST_IN_THE_LIST}`,
      `broken: ${QUICKEST}`,
      `broken: ${PRICE_TEST}`,
    ]);
    expect(round.unheld).toEqual([PRICE]);
    expect(resultsOf(round)).toEqual({ [HELD]: "unheld" });
    expect(said).toEqual([
      expect.stringMatching(LINE_WITH_TIME_OF_BREAKING),
      `No test fails when ${PRICE} is broken at its top: its wrong changes are not tried.`,
    ]);
  });

  it("starts nothing more when the only one that loads the file passes", async () => {
    const { round, started } = await roundOfTestsThat({ [QUICKEST]: "passes" });
    expect(started).toEqual([`broken: ${QUICKEST}`]);
    expect(round.unheld).toEqual([PRICE]);
  });

  it("holds the file when the quickest never ends, starts no other, and says once in seconds how long it took before it tries a wrong change", async () => {
    const before = performance.now();
    const { round, said, started } = await roundOfTestsThat(
      { [FIRST_IN_THE_LIST]: "fails", [QUICKEST]: "never ends", [PRICE_TEST]: "fails" },
      { names: 2, patience: FIVE_SECONDS_FOR_THE_QUICKEST },
    );
    const wholeSeconds = Math.ceil((performance.now() - before) / 1_000);

    expect(started).not.toContain(`broken: ${FIRST_IN_THE_LIST}`);
    expect(started).not.toContain(`broken: ${PRICE_TEST}`);
    expect(round.unheld).toEqual([]);
    expect(resultsOf(round)).toEqual({ [HELD]: "noticed", [LOOSE]: "unnoticed" });
    expect(said).toEqual([expect.stringMatching(LINE_WITH_TIME_OF_BREAKING), `Not noticed: ${LOOSE}`]);
    const took = Number(/ took (\d+) s\.$/.exec(said[0] ?? "")?.[1]);
    expect(took).toBeGreaterThanOrEqual(5);
    expect(took).toBeLessThanOrEqual(wholeSeconds);
  });
});

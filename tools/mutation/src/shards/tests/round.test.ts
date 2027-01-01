import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { Round } from "../../runs/outcome.ts";
import { changedLines } from "../../shared/patch.ts";
import { settingsOf } from "../../shared/settings.ts";
import { LINE_WITH_TIME_OF_BREAKING } from "../../testing/mutation-tool.ts";
import {
  addingAll,
  makeBare,
  makeShop,
  namesCode,
  namesTest,
  PRICE,
  PRICE_TEST,
} from "../../testing/shop.ts";
import { offeredIn } from "../../verdict/offer.ts";
import { verdictOf } from "../../verdict/verdict.ts";
import { tryAll, type Ways } from "../round.ts";

/** A round runs a real test runner a few dozen times. */
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const folder = mkdtempSync(join(tmpdir(), "boros-round-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

let shops = 0;
/** A new small repository of two packages, whose tests hold some of its code and not all of it. */
function shop(): string {
  const root = join(folder, `shop-${++shops}`);
  makeShop(root);
  return root;
}

/** A new repository of one package, with the price file and the tests that are given, and nothing else. */
function bare(
  code: string,
  tests: Readonly<Record<string, string>> = {},
  more: Readonly<Record<string, string>> = {},
): string {
  const root = join(folder, `bare-${++shops}`);
  makeBare(root, { [PRICE]: code, ...tests, ...more });
  return root;
}

/** A run on a wrong change is waited for this long here, where every test takes a moment. */
const SHORT = { leastMs: 5_000, times: 4 };

/** Tries every line of the price file of a small repository, and answers what was said meanwhile too. */
async function roundIn(root: string, more: Partial<Ways> = {}): Promise<{ round: Round; said: string[] }> {
  const text = readFileSync(join(root, PRICE), "utf8");
  const settings = settingsOf(root);
  const { targets } = offeredIn(root, changedLines(addingAll(PRICE, text)), settings);
  const said: string[] = [];
  const ways = {
    say: (line: string) => said.push(line),
    patience: SHORT,
    mostCopies: 2,
    settings,
    insideARun: false,
    ...more,
  };
  return { round: await tryAll(root, targets, ways), said };
}

function resultsOf(round: Round): Record<string, string> {
  return Object.fromEntries(
    round.outcomes.map(({ mutant, result }) => [`${mutant.line} ${mutant.shown}`, result]),
  );
}

/** Two names, of which the test holds the first only. */
const HELD = '1 the text "name0" emptied';
const LOOSE = '2 the text "name1" emptied';

describe("a round of wrong changes, with a real test runner", () => {
  it("tells apart what a test notices, what every test lets through, and what no test of the package runs", async () => {
    const root = shop();
    const { round, said } = await roundIn(root);

    expect(resultsOf(round)).toEqual({
      "2 `total > 100` taken as true": "noticed",
      "2 `total > 100` taken as false": "noticed",
      // Only the test that is not asked first holds the limit.
      "2 `total > 100` with `>=` for `>`": "noticed",
      "2 `return true;` with `false` for `true`": "noticed",
      "3 `return false;` with `true` for `false`": "noticed",
      // The label runs only in a program that a test starts.
      '7 the text "Total due:" cut to "due:"': "noticed",
      '7 the text "Total due:" cut to "Total"': "noticed",
      // The test looks for one word of the greeting, and the other may go.
      '11 the text "Welcome back," cut to "back,"': "unnoticed",
      '11 the text "Welcome back," cut to "Welcome"': "noticed",
      // A test of another package calls it, and that does not count.
      '15 the text "never called" cut to "called"': "unreached",
      '15 the text "never called" cut to "never"': "unreached",
    });
    expect(round.failing).toEqual([]);
    // Only what went unnoticed is said while the round works, each as it is found.
    expect(said.filter((line) => line.startsWith("Not noticed: ")).sort()).toEqual([
      'Not noticed: packages/shop/src/price.ts:11 the text "Welcome back," cut to "back,"',
      'Not noticed: packages/shop/src/price.ts:15 the text "never called" cut to "called"',
      'Not noticed: packages/shop/src/price.ts:15 the text "never called" cut to "never"',
    ]);
  });

  it("refuses a case that a change adds when no test drives a value through it", async () => {
    const code = `export function legs(animal: string): number {
  switch (animal) {
    case "cat":
      return 4;
    case "bird":
      return 2;
  }
  return 0;
}
`;
    const test = `import { expect, it } from "vitest";
import { legs } from "./price.ts";
it("counts the legs of a cat", () => { expect(legs("cat")).toBe(4); });
`;
    const { round } = await roundIn(bare(code, { [PRICE_TEST]: test }));
    expect(resultsOf(round)).toEqual({
      '3 `case "cat": return 4;` left out': "noticed",
      '3 the text "cat" emptied': "noticed",
      '5 `case "bird": return 2;` left out': "unnoticed",
      '5 the text "bird" emptied': "unnoticed",
    });
    expect(
      verdictOf({ ...round, excused: [], unkinded: [], lines: 2, notTried: 0, takenAsKept: 0 }).passes,
    ).toBe(false);
  });

  it("waits for a run on a wrong change as many times as the tests took on the right code, when that is more", async () => {
    // Hardly any time at the least, and sixty times what the tests took before: enough for them to
    // end. Were it not counted from that time, every run would be cut short, and taken for a notice.
    const root = bare(namesCode(2), { [PRICE_TEST]: namesTest(1) });
    const { round } = await roundIn(root, { patience: { leastMs: 1, times: 60 } });
    expect(resultsOf(round)).toEqual({ [HELD]: "noticed", [LOOSE]: "unnoticed" });
  });

  it("leaves the repository as it was, to the last file", async () => {
    const root = bare(namesCode(2), { [PRICE_TEST]: namesTest(1) });
    const files = () => [
      readdirSync(root).sort(),
      readdirSync(join(root, "packages"), { recursive: true }).sort(),
    ];
    const before = files();
    await roundIn(root);

    expect(readFileSync(join(root, PRICE), "utf8")).toBe(namesCode(2));
    expect(files()).toEqual(before);
    expect(before[0]).toEqual(["node_modules", "package.json", "packages", "vitest.config.ts"]);
  });

  it("leaves out a test file that fails with the code as it is, names it, and goes on with the others", async () => {
    const broken =
      'import { expect, it } from "vitest";\nit("fails", () => { expect("the code as it is").toBe("fine"); });\n';
    const tests = { [PRICE_TEST]: namesTest(1), "packages/shop/src/broken.test.ts": broken };
    const { round } = await roundIn(bare(namesCode(2), tests));

    expect(round.failing.map(({ kind, file }) => ({ kind, file }))).toEqual([
      { kind: "failing", file: "packages/shop/src/broken.test.ts" },
    ]);
    expect(round.failing[0]?.output).toContain("the code as it is");
    expect(resultsOf(round)).toEqual({ [HELD]: "noticed", [LOOSE]: "unnoticed" });
  });

  it("gives a test file that fails with the code as it is one more run, and no more than that", async () => {
    // The only test that holds the name fails its first runs in a copy, as many of them as it is told.
    const holdsTheName = (
      failures: number,
    ) => `import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import { NAME0 } from "./price.ts";
const count = new URL("./runs-so-far", import.meta.url);
it("fails ${failures} times, and holds the name after that", () => {
  const runs = existsSync(count) ? Number(readFileSync(count, "utf8")) : 0;
  writeFileSync(count, String(runs + 1));
  expect(runs).toBeGreaterThanOrEqual(${failures});
  expect(NAME0).toBe("name0");
});
`;
    const once = bare(namesCode(1), { [PRICE_TEST]: holdsTheName(1) });
    const afterOne = (await roundIn(once, { mostCopies: 1 })).round;
    expect(afterOne.failing).toEqual([]);
    expect(resultsOf(afterOne)).toEqual({ [HELD]: "noticed" });

    // After two failures it is left out, and then no test is left that runs the name at all.
    const twice = bare(namesCode(1), { [PRICE_TEST]: holdsTheName(2) });
    const afterTwo = (await roundIn(twice, { mostCopies: 1 })).round;
    expect(afterTwo.failing.map(({ file }) => file)).toEqual([PRICE_TEST]);
    expect(resultsOf(afterTwo)).toEqual({ [HELD]: "unreached" });
  });

  it("counts a test that never ends on a wrong change as one that noticed it, by running out of time", async () => {
    const waits = `export function shipsFree(total: number): boolean {
  let left = total;
  while (left > 100) left -= 100;
  return left === 100;
}
`;
    const test = `import { expect, it } from "vitest";
import { shipsFree } from "./price.ts";
it("ships for free at a round hundred", () => { expect(shipsFree(300)).toBe(true); });
`;
    const root = bare(waits, { [PRICE_TEST]: test });
    const { round } = await roundIn(root, { patience: { leastMs: 2_000, times: 4 } });

    // With the step left out, the loop goes round for ever. The run is ended, and that is a notice.
    expect(resultsOf(round)["3 `left -= 100;` left out"]).toBe("timed out");
    expect(resultsOf(round)["4 `left === 100` with `!==` for `===`"]).toBe("noticed");
  });

  it("judges each wrong change on its own text, also right after another of the same size in the same copy", async () => {
    // Taking one from another is noticed. Dividing by one for multiplying by one is not. The two
    // changes are as long as what they replace, and they are tried one after the other in one copy:
    // a runner that kept anything of the first run would answer the second with it.
    const sums = (first: string, second: string) => `${first}\n${second}\n`;
    const taken = "export function sum(a: number, b: number): number {\n  return a + b;\n}";
    const scaled = "export function scaled(a: number, b: number): number {\n  return a * b;\n}";
    const test = `import { expect, it } from "vitest";
import { scaled, sum } from "./price.ts";
it("adds, and scales by one", () => {
  expect(sum(2, 3)).toBe(5);
  expect(scaled(4, 1)).toBe(4);
});
`;
    const inOrder = async (code: string) => {
      const { round } = await roundIn(bare(code, { [PRICE_TEST]: test }), { mostCopies: 1 });
      return round.outcomes.map(({ mutant, result }) => `${mutant.shown}: ${result}`);
    };

    expect(await inOrder(sums(taken, scaled))).toEqual([
      "`a + b` with `-` for `+`: noticed",
      "`a * b` with `/` for `*`: unnoticed",
    ]);
    expect(await inOrder(sums(scaled, taken))).toEqual([
      "`a * b` with `/` for `*`: unnoticed",
      "`a + b` with `-` for `+`: noticed",
    ]);
  });

  it("does not take a runner that cannot run for a test that noticed: the round ends, saying so", async () => {
    // The runner of this repository breaks once a file is there, and its last test file writes it.
    const config = `import { existsSync } from "node:fs";
import { defineConfig } from "vitest/config";
if (existsSync(new URL("./the-runner-is-broken", import.meta.url))) throw new Error("this machine has no runner");
export default defineConfig({ test: { include: ["packages/**/src/**/*.test.ts"] } });
`;
    const breaker = `import { writeFileSync } from "node:fs";
import { it } from "vitest";
it("breaks the runner for every run after this one", () => {
  writeFileSync(new URL("../../../the-runner-is-broken", import.meta.url), "");
});
`;
    const tests = { [PRICE_TEST]: namesTest(1), "packages/shop/src/zz-breaker.test.ts": breaker };
    const root = bare(namesCode(1), tests, { "vitest.config.ts": config });

    await expect(roundIn(root, { mostCopies: 1 })).rejects.toThrow(
      /^The test runner could not be run on a wrong change, twice\. The end of what it printed:\n[\s\S]*this machine has no runner/,
    );
  });

  it("tries no more at a time than it may, than the machine has processors, and than there are changes to try", async () => {
    const first = (said: string[]) => said[0]?.replace(/^.*as it is, in (\d+ cop(?:y|ies)),.*$/, "$1");
    const names = (count: number) => bare(namesCode(count), { [PRICE_TEST]: namesTest(count) });
    expect(first((await roundIn(names(1), { mostCopies: 8 })).said)).toBe("1 copy");
    expect(first((await roundIn(names(3), { mostCopies: 2 })).said)).toBe("2 copies");
    expect(first((await roundIn(names(3), { mostCopies: 10_000 })).said)).toBe(
      `${Math.min(3, availableParallelism())} copies`,
    );
  });

  it("says how far it is while it works", async () => {
    const { round, said } = await roundIn(bare(namesCode(30)));

    expect(round.outcomes).toHaveLength(30);
    // No test of the package reads these words, so each one is said as soon as it is found.
    expect(said[0]).toBe(
      "Running the tests of the packages on the code as it is, in 2 copies, to see which code each one runs.",
    );
    expect(said[1]).toMatch(LINE_WITH_TIME_OF_BREAKING);
    expect(said.filter((line) => line.startsWith("Tried"))).toEqual(["Tried 25 of 30 wrong changes."]);
    expect(said.filter((line) => line.startsWith("Not noticed: "))).toHaveLength(30);
    expect(said).toContain('Not noticed: packages/shop/src/price.ts:1 the text "name0" emptied');
    expect(said).toHaveLength(33);
  });
});

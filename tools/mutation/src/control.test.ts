import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { offeredIn } from "./offer.ts";
import type { Round } from "./outcome.ts";
import { changedLines } from "./patch.ts";
import { tryAll } from "./round.ts";
import { settingsOf } from "./settings.ts";
import { addingAll, makeBare, namesCode, namesTest, PRICE, PRICE_TEST } from "./testing/shop.ts";

/** A round runs a real test runner a few dozen times. */
vi.setConfig({ testTimeout: 120_000 });

const folder = mkdtempSync(join(tmpdir(), "boros-control-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

/** A second file of code beside the price file. */
const OTHER = "packages/shop/src/other.ts";

let projects = 0;

/** Tries every line of the given files of a new repository of one package, in one copy unless told otherwise. */
async function roundOf(files: Readonly<Record<string, string>>, tried: readonly string[], mostCopies = 1) {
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
    mostCopies,
    settings,
  });
  return { root, round, said };
}

function resultsOf(round: Round): Record<string, string> {
  return Object.fromEntries(
    round.outcomes.map(({ mutant, result }) => [`${mutant.file}:${mutant.line} ${mutant.shown}`, result]),
  );
}

/** A test that loads the price file and passes whatever the file does when it is loaded. */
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
    // Two copies: the first checks the other file and the second the price file. Then the second
    // tries the second wrong change of the other file, whose test loads the price file too.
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
    const { round } = await roundOf(files, [OTHER, PRICE], 2);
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

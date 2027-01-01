import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { SEED_GIVEN } from "../testing/found.ts";
import { leaveOutTimeOfRound, runMutationTool } from "../testing/mutation-tool.ts";
import { makeProjectOfNames, sayTaken } from "../testing/project-of-names.ts";
import { namesCode, namesTest, PRICE, PRICE_TEST, writeIn } from "../testing/shop.ts";

vi.setConfig({ testTimeout: 300_000 });

const top = mkdtempSync(join(tmpdir(), "boros-taken-verdicts-"));
afterAll(() => rmSync(top, { recursive: true, force: true }));

const NEW_TEST = "packages/shop/src/names.test.ts";

describe("a round after one that kept its verdicts", () => {
  it("tries what went unnoticed once a mend adds a test, and of what was noticed one alone, also over the same files after that", () => {
    const { root, runRound } = makeProjectOfNames(top, 4, 3);
    const first = runRound();
    expect([first.status, first.tried]).toEqual([1, ["1 noticed", "2 noticed", "3 noticed", "4 unnoticed"]]);

    writeIn(root, NEW_TEST, namesTest(4));
    const mended = runRound("1/1", undefined, "--most", "2");
    expect([mended.status, mended.tried]).toEqual([
      0,
      [expect.stringMatching(/^[123] noticed$/), "4 noticed"],
    ]);
    const lines = mended.printed.trimEnd().split("\n");
    expect(lines[1]).toMatch(/^Mutation: shard 1 of 1: 2 of the 2 wrong changes to try, in 1 files\. /);
    expect(lines.slice(-3)).toEqual([
      "Mutation: 2 wrong changes were made to the lines of this change, one at a time, and a test noticed every one.",
      sayTaken("2 wrong changes", 2),
      SEED_GIVEN,
    ]);

    const same = runRound();
    expect([same.status, same.tried]).toEqual([0, [expect.stringMatching(/^[1-4] noticed$/)]]);
    expect(same.printed.trimEnd().split("\n").at(-2)).toBe(sayTaken("3 wrong changes", 1));
    expect(`${mended.printed}${same.printed}`).not.toContain("kept verdict");
  });

  it("tries a wrong change again, and may refuse it, when a file that its verdict rests on is another one", () => {
    const DEEP = "packages/shop/src/testing/deep.ts";
    const files = {
      [PRICE_TEST]: `import { expect, it } from "vitest";
import * as names from "./price.ts";
import { HELD } from "./testing/held.ts";
it("holds the names", () => expect(Object.values(names)).toEqual(expect.arrayContaining(HELD)));
`,
      "packages/shop/src/testing/held.ts": 'export { HELD } from "./deep.ts";\n',
      [DEEP]: 'export const HELD = ["name0", "name1"];\n',
    };
    const { inside, root, folder, runRound } = makeProjectOfNames(top, 2, 2, files);
    expect(runRound()).toMatchObject({ status: 0, tried: ["1 noticed", "2 noticed"] });

    const edits: readonly (readonly [string, string, string])[] = [
      [PRICE, `${namesCode(2)}\n`, "noticed"],
      [
        PRICE_TEST,
        'import { it } from "vitest";\nimport "./price.ts";\nit("holds nothing", () => {});\n',
        "unnoticed",
      ],
      [DEEP, "export const HELD = [];\n", "unnoticed"],
      ["pnpm-lock.yaml", "packages:\n\n  vitest@5.1.3:\n    resolution: {}\n", "noticed"],
    ];
    const asTheyWere = join(inside, "as-they-were");
    cpSync(root, asTheyWere, { recursive: true, verbatimSymlinks: true });
    for (const [place, [file, text, result]] of edits.entries()) {
      const keptBefore = join(inside, `parts-${place}`);
      cpSync(folder, keptBefore, { recursive: true });
      writeIn(root, file, text);
      const { status, printed, tried } = runRound("1/1", keptBefore);
      const expected = [`1 ${result}`, `2 ${result}`];
      expect([file, tried, status]).toEqual([file, expected, result === "noticed" ? 0 : 1]);
      expect(printed).not.toContain("Taken as noticed");
      cpSync(join(asTheyWere, file), join(root, file));
    }
    const same = runRound();
    expect([same.status, same.tried]).toEqual([0, [expect.stringMatching(/^[12] noticed$/)]]);
  });

  it("tries again what a file noticed that the settings no longer name as a test, or when they turn it off", () => {
    const { root, runRound, change } = makeProjectOfNames(top, 2, 2, { [NEW_TEST]: namesTest(1) });
    expect(runRound()).toMatchObject({ status: 0, tried: ["1 noticed", "2 noticed"] });
    writeIn(root, "mutation.json", '{ "keptVerdicts": false }');
    const off = runRound();
    expect(off).toMatchObject({ status: 0, tried: ["1 noticed", "2 noticed"] });
    const without = runMutationTool([...change, "--shard", "1/1"]);
    expect(leaveOutTimeOfRound(off.printed)).toBe(
      `Split of the wrong changes: hash\n${leaveOutTimeOfRound(without.printed)}`,
    );
    writeIn(root, "mutation.json", '{ "tests": ["**/names.test.ts"] }');
    expect(runRound()).toMatchObject({ status: 1, tried: ["1 noticed", "2 unnoticed"] });
  });
});

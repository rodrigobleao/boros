import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { SEED_GIVEN } from "../testing/found.ts";
import { keepAsNoticed, listWrongChangesOfPatch } from "../testing/kept-in-folder.ts";
import { runMutationTool } from "../testing/mutation-tool.ts";
import { sayTaken } from "../testing/project-of-names.ts";
import { makeProjectWithReadFile } from "../testing/project-with-read-file.ts";
import { addingAll, namesCode, namesTest, PRICE, PRICE_TEST, writeIn } from "../testing/shop.ts";

vi.setConfig({ testTimeout: 300_000 });

const top = mkdtempSync(join(tmpdir(), "boros-kept-verdict-differs-"));
afterAll(() => rmSync(top, { recursive: true, force: true }));

const LINE_OF_DIFFERENCE =
  /^A kept verdict differs: packages\/shop\/src\/price\.ts:(\d+) the text "name\d+" emptied$/;

function findLinesOfDifference(printed: string): string[] {
  return printed.split("\n").filter((line) => LINE_OF_DIFFERENCE.test(line));
}

describe("a round after a file changed that the noticing test reads and does not import", () => {
  it("is refused by the shard that tries one of them anyway, which says so and tries all that was taken", () => {
    const { inside, folder, runRound, sayInReadFile } = makeProjectWithReadFile(top, 4, 4);
    expect(runRound().status).toBe(0);
    sayInReadFile(0);
    const shards = ["1/2", "2/2"].map((shard, place) => {
      const own = join(inside, `own-${place}`);
      cpSync(folder, own, { recursive: true });
      return runRound(shard, own);
    });
    const [refusing, other] = shards.toSorted((one, next) => next.tried.length - one.tried.length);

    expect([other?.status, other?.tried]).toEqual([0, []]);
    expect(other?.printed.trimEnd().split("\n").at(-1)).toBe(sayTaken("3 wrong changes", 0));
    expect(findLinesOfDifference(other?.printed ?? "")).toEqual([]);

    expect(refusing?.status).toBe(1);
    expect(refusing?.tried.toSorted()).toEqual(["1 unnoticed", "2 unnoticed", "3 unnoticed", "4 unnoticed"]);
    const printed = refusing?.printed ?? "";
    expect(findLinesOfDifference(printed)).toHaveLength(1);
    expect(printed).toContain(
      "\nAfter a kept verdict that differs, a shard takes none. This one now tries all that was taken, 3, and again what differs, 1.\n",
    );
    expect(printed).toContain(
      `\nMutation: 4 wrong changes were made to the lines of this change, one at a time, and a test noticed 0. Every one has to be noticed.\n${SEED_GIVEN}\nThe work is refused: 4 went unnoticed.\n`,
    );
    expect(printed.trimEnd().split("\n").slice(-4)).toEqual(
      [1, 2, 3, 4].map((line) => `${PRICE}:${line} the text "name${line - 1}" emptied`),
    );
  });

  it("goes on with its kept verdicts when another test notices the one that is tried anyway", () => {
    const { root, runRound, sayInReadFile } = makeProjectWithReadFile(top, 3, 3);
    expect(runRound().status).toBe(0);
    sayInReadFile(0);
    writeIn(root, "packages/shop/src/names.test.ts", namesTest(3));
    const { status, tried, printed } = runRound();
    expect([status, tried]).toEqual([0, [expect.stringMatching(/^[123] noticed$/)]]);
    expect(findLinesOfDifference(printed)).toEqual([]);
    expect(printed.trimEnd().split("\n").at(-2)).toBe(sayTaken("2 wrong changes", 1));
  });

  it("shows nothing of it when the key is off, or nothing is kept", () => {
    const { root, folder, runRound, sayInReadFile } = makeProjectWithReadFile(top, 2, 2);
    expect(runRound().status).toBe(0);
    sayInReadFile(0);
    writeIn(root, "mutation.json", '{ "keptVerdicts": false }');
    const off = runRound();
    rmSync(folder, { recursive: true });
    rmSync(join(root, "mutation.json"));
    const withNothingKept = runRound();
    for (const { status, tried, printed } of [off, withNothingKept]) {
      expect([status, tried.toSorted()]).toEqual([1, ["1 unnoticed", "2 unnoticed"]]);
      expect(printed).not.toMatch(/kept verdict|Taken as noticed/);
    }
  });
});

describe("a shard that meets a difference after the round took", () => {
  function runWithKept(kept: number, offered: number) {
    const { inside, root, folder, change } = makeProjectWithReadFile(top, offered, "loads none");
    const mutants = listWrongChangesOfPatch(root, addingAll(PRICE, namesCode(offered)));
    keepAsNoticed(root, folder, mutants.slice(0, kept), PRICE_TEST);
    const outcomes = join(inside, "outcomes.json");
    const asked = [...change, "--shard", "1/1", "--prepared", folder, "--outcomes", outcomes];
    return { ...runMutationTool(asked), wroteOutcomes: existsSync(outcomes) };
  }

  const WHY_NOT_TRIED =
    "After a kept verdict that differs, a shard takes none. This one cannot try what was taken: 161 wrong changes, and one shard tries at most 160 beside its own.";

  it("160 verdicts tries them all, and every one that it had tried anyway again", () => {
    const { status, printed } = runWithKept(169, 169);
    expect(findLinesOfDifference(printed)).toHaveLength(9);
    expect(printed).toContain(
      "\nAfter a kept verdict that differs, a shard takes none. This one now tries all that was taken, 160, and again what differs, 9.\n",
    );
    expect(printed).toContain("\nMutation: 169 wrong changes were made to the lines of this change, ");
    expect(printed).toContain("\nThe work is refused: 169 went unnoticed.\n");
    expect(status).toBe(1);
  });

  it("161 verdicts tells nothing, and says what differs and why it does not go on", () => {
    const { status, printed, wroteOutcomes } = runWithKept(170, 170);
    expect(findLinesOfDifference(printed)).toHaveLength(9);
    expect(printed.trimEnd().split("\n").at(-1)).toBe(
      `Mutation: nothing can be told. ${WHY_NOT_TRIED} Start the round again with no kept verdicts.`,
    );
    expect([status, wroteOutcomes]).toEqual([2, false]);
  });

  it("161 verdicts is refused for what went unnoticed of its own share, and for nothing that was kept", () => {
    const { status, printed } = runWithKept(170, 171);
    expect(findLinesOfDifference(printed)).toHaveLength(9);
    expect(printed).toContain(`\n${WHY_NOT_TRIED}\n`);
    const closing = printed.slice(printed.indexOf("\nMutation: 1 wrong change was made")).trimEnd();
    expect(closing.split("\n").slice(1, 4)).toEqual([
      "Mutation: 1 wrong change was made to the lines of this change, one at a time, and a test noticed 0. Every one has to be noticed.",
      SEED_GIVEN,
      "The work is refused: 1 went unnoticed.",
    ]);
    expect(closing.split("\n").slice(-2)).toEqual([
      "The mutation gate refused these lines of the change:",
      `${PRICE}:171 the text "name170" emptied, in code that no test of its package runs`,
    ]);
    expect(status).toBe(1);
  });
});

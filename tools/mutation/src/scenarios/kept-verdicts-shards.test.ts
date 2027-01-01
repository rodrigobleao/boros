import { cpSync, mkdtempSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { keepAsNoticed, listWrongChangesOfPatch } from "../testing/kept-in-folder.ts";
import { EVERY_ONE_WAS_TAKEN, makeProjectOfNames, sayTaken } from "../testing/project-of-names.ts";
import { addingAll, namesCode, PRICE, PRICE_TEST } from "../testing/shop.ts";

vi.setConfig({ testTimeout: 300_000 });

const top = mkdtempSync(join(tmpdir(), "boros-taken-by-shards-"));
afterAll(() => rmSync(top, { recursive: true, force: true }));

describe("two shards over one kept set", () => {
  it("try each wrong change that is left exactly once between them, also when one of them holds none", () => {
    const { inside, root, folder, runRound } = makeProjectOfNames(top, 7, 7);
    const mutants = listWrongChangesOfPatch(root, addingAll(PRICE, namesCode(7)));
    const runBothShards = (name: string) =>
      ["1/2", "2/2"].map((shard, place) => {
        const own = join(inside, `${name}-${place}`);
        cpSync(folder, own, { recursive: true });
        return runRound(shard, own);
      });
    keepAsNoticed(root, folder, mutants.slice(0, 2), PRICE_TEST);
    const shards = runBothShards("five-left");
    expect(shards.map(({ status }) => status)).toEqual([0, 0]);
    expect(shards.flatMap(({ tried }) => tried).sort()).toEqual(
      [3, 4, 5, 6, 7].map((line) => `${line} noticed`),
    );
    for (const { printed, tried } of shards)
      expect(printed.split("\n")).toContain(sayTaken("2 wrong changes", tried.length));

    keepAsNoticed(root, folder, mutants.slice(0, 6), PRICE_TEST);
    const ofOneLeft = runBothShards("one-left");
    expect(ofOneLeft.flatMap(({ tried }) => tried)).toEqual(["7 noticed"]);
    const place = ofOneLeft.findIndex(({ tried }) => tried.length === 0);
    expect(ofOneLeft[place]).toEqual({
      status: 0,
      printed: `Split of the wrong changes: hash\nMutation: shard ${place + 1} of 2 holds none of the 1 wrong changes to try: the other shards try them.\n${sayTaken("6 wrong changes", 0)}\n`,
      tried: [],
    });
  });
});

describe("a change whose every wrong change is taken, in a project where nothing is installed", () => {
  function runWithEveryVerdictKept(code: string) {
    const { root, folder, runRound } = makeProjectOfNames(top, 0, 1, { [PRICE]: code });
    keepAsNoticed(root, folder, listWrongChangesOfPatch(root, addingAll(PRICE, code)), PRICE_TEST);
    unlinkSync(join(root, "node_modules"));
    return runRound("2/2");
  }

  const excusedLines = (count: number): string =>
    Array.from(
      { length: count },
      (_, place) => `// unobservable: quiet: shown to nobody at all\nexport const QUIET${place} = "quiet";\n`,
    ).join("");

  it("passes with two excused lines, and is refused with three", () => {
    const allowed = runWithEveryVerdictKept(`${namesCode(1)}${excusedLines(2)}`);
    expect([allowed.status, allowed.tried]).toEqual([0, []]);
    expect(allowed.printed.trimEnd().split("\n").slice(-2)).toEqual([
      `${EVERY_ONE_WAS_TAKEN} 2 lines say that no test can see them go wrong.`,
      sayTaken("1 wrong change", 0),
    ]);
    const tooMany = runWithEveryVerdictKept(`${namesCode(1)}${excusedLines(3)}`);
    expect([tooMany.status, tooMany.tried]).toEqual([1, []]);
    expect(tooMany.printed).toContain(
      `\n${EVERY_ONE_WAS_TAKEN} 3 lines say that no test can see them go wrong.\n${sayTaken("1 wrong change", 0)}\nThe work is refused: 3 lines say that no test can see them go wrong, and at most 2 may in a change of this size. `,
    );
  });

  it("is refused for a line that excuses itself and names no kind", () => {
    const { status, printed } = runWithEveryVerdictKept(
      `// unobservable: shown to nobody at all\n${namesCode(1)}`,
    );
    expect(status).toBe(1);
    expect(printed).toContain(
      "\nThe work is refused: 1 line says that no test can see the line below go wrong, and not which kind of line that is. ",
    );
  });
});

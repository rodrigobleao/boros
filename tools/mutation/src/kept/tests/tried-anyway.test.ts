import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { Mutant } from "../../mutants/mutant.ts";
import { settingsOf } from "../../shared/settings.ts";
import { keepAsNoticed } from "../../testing/kept-in-folder.ts";
import {
  CHANGED,
  NOTICED,
  NOTICING_TEST,
  PROJECT_TO_MARK,
  writeProjectInFolder,
} from "../../testing/project-to-mark.ts";
import { takeKeptVerdicts } from "../taken-verdicts.ts";

const top = mkdtempSync(join(tmpdir(), "boros-tried-anyway-"));
afterAll(() => rmSync(top, { recursive: true, force: true }));

const OTHER_TEST = "packages/cart/src/tests/other.test.ts";
const root = join(top, "project");
writeProjectInFolder(root, { ...PROJECT_TO_MARK, [OTHER_TEST]: 'import "../price.ts";\n' });

const WRONG_CHANGES: readonly Mutant[] = Array.from({ length: 41 }, (_, start) => ({
  ...NOTICED.mutant,
  start,
  line: 1,
  at: start,
  shown: "made wrong",
  scope: -1,
}));

let folders = 0;

function keepFirst(count: number): string {
  const folder = join(top, `kept-${++folders}`);
  keepAsNoticed(root, folder, WRONG_CHANGES.slice(0, count), NOTICING_TEST);
  return folder;
}

function takeFrom(folder: string, patch = "a change") {
  const offered = [{ file: CHANGED, text: PROJECT_TO_MARK[CHANGED] ?? "", mutants: WRONG_CHANGES }];
  const offer = { root, patch, offered, settings: settingsOf(root), insideARun: false };
  return takeKeptVerdicts(offer, folder);
}

describe("of the kept verdicts that a call could take", () => {
  it.each([
    [0, 0],
    [1, 1],
    [20, 1],
    [21, 2],
    [40, 2],
    [41, 3],
  ])(
    "with %i there, %i are tried anyway, among what is left and in the order of the change",
    (kept, anyway) => {
      const { taken, triedAnyway, left } = takeFrom(keepFirst(kept));
      expect([triedAnyway.length, taken.length]).toEqual([anyway, kept - anyway]);
      const isInOneOfThem = (mutant: Mutant): boolean =>
        triedAnyway.includes(mutant) !== taken.includes(mutant);
      expect(WRONG_CHANGES.filter(isInOneOfThem)).toEqual(WRONG_CHANGES.slice(0, kept));
      expect(left.flatMap(({ mutants }) => mutants)).toEqual(
        WRONG_CHANGES.filter((mutant) => !taken.includes(mutant)),
      );
    },
  );

  it("the same ones are tried anyway from every copy of the folder, and other ones with another patch", () => {
    const folder = keepFirst(20);
    const copy = join(top, "copy");
    cpSync(folder, copy, { recursive: true });
    const chosen = (patch: string, from = folder) => takeFrom(from, patch).triedAnyway[0]?.start;
    const patches = Array.from({ length: 10 }, (_, place) => `a change after mend ${place}`);
    const chosenByEach = patches.map((patch) => chosen(patch));
    expect(patches.map((patch) => chosen(patch, copy))).toEqual(chosenByEach);
    expect(new Set(chosenByEach).size).toBeGreaterThan(3);
  });

  it("the marks decide too: with another lock, one patch chooses other ones", () => {
    const lock = PROJECT_TO_MARK["pnpm-lock.yaml"] ?? "";
    const chosenWithEachLock = Array.from({ length: 10 }, (_, place) => {
      writeProjectInFolder(root, { "pnpm-lock.yaml": `${lock}# ${place}\n` });
      return takeFrom(keepFirst(20)).triedAnyway[0]?.start;
    });
    writeProjectInFolder(root, { "pnpm-lock.yaml": lock });
    expect(new Set(chosenWithEachLock).size).toBeGreaterThan(3);
  });

  it("a wrong change that two tests noticed counts once", () => {
    const folder = keepFirst(20);
    keepAsNoticed(root, folder, WRONG_CHANGES.slice(0, 20), OTHER_TEST);
    const { taken, triedAnyway } = takeFrom(folder);
    expect([taken.length, triedAnyway.length]).toEqual([19, 1]);
  });
});

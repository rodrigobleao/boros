import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  MIN_TEST_FILES_TO_PREPARE_IN_PARTS,
  MIN_WRONG_CHANGES_TO_PREPARE_IN_PARTS,
} from "../../constants.ts";
import { changedLines } from "../../shared/patch.ts";
import { settingsOf } from "../../shared/settings.ts";
import { makeProject, patchOf } from "../../testing/projects.ts";
import { changeOfTwoPackages } from "../../testing/two-packages.ts";
import { offeredIn } from "../../verdict/offer.ts";
import {
  type ChangeOfProject,
  findLargeChangeToPrepare,
  isSmallChange,
  LEAST_SIZE_TO_PREPARE_IN_PARTS,
} from "../large-change.ts";

const folder = mkdtempSync(join(tmpdir(), "boros-large-change-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

describe("a change too small to be prepared in parts", () => {
  it.each([
    ["is one wrong change short, whatever its test files", -1, 1_000, true],
    ["is one test file short, whatever its wrong changes", 1_000, -1, true],
    ["is one short of both", -1, -1, true],
    ["is not one that has just as many of both as are asked", 0, 0, false],
    ["is not one that has more of both", 1, 1, false],
  ])("%s", (_, wrongChangesMore, testFilesMore, small) => {
    const size = {
      wrongChanges: MIN_WRONG_CHANGES_TO_PREPARE_IN_PARTS + wrongChangesMore,
      testFiles: MIN_TEST_FILES_TO_PREPARE_IN_PARTS + testFilesMore,
    };
    expect(isSmallChange(size, LEAST_SIZE_TO_PREPARE_IN_PARTS)).toBe(small);
  });

  it("has fewer than a hundred of either", () => {
    expect(LEAST_SIZE_TO_PREPARE_IN_PARTS).toEqual({ wrongChanges: 100, testFiles: 100 });
  });
});

describe("a large change to prepare", () => {
  const sample = changeOfTwoPackages(join(folder, "starts"));
  const root = join(folder, "project");
  makeProject(root, sample);
  const patch = patchOf(sample);
  const settings = settingsOf(root);
  const { targets } = offeredIn(root, changedLines(patch), settings);

  function findChangeToPrepare(insideARun: boolean, testFiles: number) {
    const change: ChangeOfProject = { root, patch, targets, settings, insideARun };
    return findLargeChangeToPrepare(change, { wrongChanges: 1, testFiles });
  }

  function testFilesToPrepare(insideARun: boolean, testFiles: number): string[] | undefined {
    return findChangeToPrepare(insideARun, testFiles)?.tests.map(({ file }) => file);
  }

  it("holds its patch and its wrong changes, by which a part made for another is told apart, also outside any repository", () => {
    expect(findChangeToPrepare(false, 6)).toMatchObject({ patch, targets });
  });

  it("has all test files of its packages to run outside a run", () => {
    expect(testFilesToPrepare(false, 6)).toEqual([
      "packages/cart/src/broken.test.ts",
      "packages/cart/src/price.test.ts",
      "packages/cart/src/served.test.ts",
      "packages/stock/src/broken.test.ts",
      "packages/stock/src/count.test.ts",
      "packages/stock/src/served.test.ts",
    ]);
  });

  it("leaves out inside a run the test files that cannot pass there, which do not count for its size either", () => {
    expect(testFilesToPrepare(true, 4)).toEqual([
      "packages/cart/src/broken.test.ts",
      "packages/cart/src/price.test.ts",
      "packages/stock/src/broken.test.ts",
      "packages/stock/src/count.test.ts",
    ]);
    expect(testFilesToPrepare(true, 5)).toBeUndefined();
  });
});

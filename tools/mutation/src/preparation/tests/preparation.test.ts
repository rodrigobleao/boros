import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { workInCopies } from "../../runs/copies.ts";
import { changedLines } from "../../shared/patch.ts";
import { settingsOf } from "../../shared/settings.ts";
import { makeProject, patchOf, type Sample } from "../../testing/projects.ts";
import { namesCode } from "../../testing/shop.ts";
import {
  CART_CODE_FILE,
  CODE_OF_BOTH_PACKAGES,
  changeOfTwoPackages,
  STOCK_CODE_FILE,
} from "../../testing/two-packages.ts";
import { offeredIn } from "../../verdict/offer.ts";
import { findTestsOfChange, prepareInCopies, prepareRound } from "../preparation.ts";

vi.setConfig({ testTimeout: 120_000 });

const folder = mkdtempSync(join(tmpdir(), "boros-preparation-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

let projects = 0;

function projectOf(sample: Sample) {
  const root = join(folder, `project-${++projects}`);
  makeProject(root, sample);
  const settings = settingsOf(root);
  const { targets } = offeredIn(root, changedLines(patchOf(sample)), settings);
  const { toRun } = findTestsOfChange(root, targets, settings, true);
  const said: string[] = [];
  const say = (line: string): void => {
    said.push(line);
  };
  return { root, settings, targets, toRun, said, say };
}

function placeOfBody(name: string): number {
  return CODE_OF_BOTH_PACKAGES.indexOf("{", CODE_OF_BOTH_PACKAGES.indexOf(name)) + 1;
}

describe("the preparation of a round", () => {
  it("says of each test file its time and what it alone reached, by the paths of the files, or what it printed when it fails", async () => {
    const { root, settings, targets, toRun, say } = projectOf(changeOfTwoPackages(join(folder, "starts")));
    const preparation = await prepareRound(root, targets, toRun, { say, mostCopies: 1, settings });

    const failing = {
      kind: "failing",
      output: expect.stringContaining("the code as it is"),
    };
    const passing = { kind: "passing", ms: expect.any(Number) };
    expect(preparation).toEqual([
      { ...failing, file: "packages/cart/src/broken.test.ts", inPackage: "packages/cart" },
      {
        ...passing,
        file: "packages/cart/src/price.test.ts",
        inPackage: "packages/cart",
        reached: new Set([
          `${CART_CODE_FILE}:-1`,
          `${CART_CODE_FILE}:${placeOfBody("held")}`,
          `${CART_CODE_FILE}:${placeOfBody("loose")}`,
          `${CART_CODE_FILE}:${placeOfBody("served")}`,
        ]),
      },
      { ...failing, file: "packages/stock/src/broken.test.ts", inPackage: "packages/stock" },
      {
        ...passing,
        file: "packages/stock/src/count.test.ts",
        inPackage: "packages/stock",
        reached: new Set([
          `${STOCK_CODE_FILE}:-1`,
          `${STOCK_CODE_FILE}:${placeOfBody("held")}`,
          `${STOCK_CODE_FILE}:${placeOfBody("loose")}`,
        ]),
      },
    ]);
  });

  it("leaves the code in the copies as it was, with no mark in it", async () => {
    const { root, settings, targets, toRun, say } = projectOf(changeOfTwoPackages(join(folder, "starts")));
    const texts = await workInCopies(root, { count: 2, notCopied: settings.notCopied }, async (copies) => {
      const preparation = await prepareInCopies(targets, toRun, copies, say);
      expect(preparation).toHaveLength(4);
      return copies.flatMap(({ dir }) =>
        [CART_CODE_FILE, STOCK_CODE_FILE].map((file) => readFileSync(join(dir, file), "utf8")),
      );
    });
    expect(texts).toEqual(Array.from({ length: 4 }, () => CODE_OF_BOTH_PACKAGES));
  });
});

describe("the preparation of only some of the test files", () => {
  const testNamed = (name: string) => `src/${name}.test.ts`;
  const holdsTheName = `import { expect, it } from "vitest";
import { NAME0 } from "./price.ts";
it("holds the name", () => { expect(NAME0).toBe("name0"); });
`;
  const sample: Sample = {
    files: {
      "package.json": '{ "name": "one", "private": true, "type": "module" }\n',
      "src/price.ts": namesCode(1),
      ...Object.fromEntries(["a", "b", "c", "d"].map((name) => [testNamed(name), holdsTheName])),
    },
    changed: ["src/price.ts"],
  };

  it("runs those alone, in as many copies as there are of them, and no more than the machine and the option allow", async () => {
    const { root, settings, targets, toRun, said, say } = projectOf(sample);
    expect(targets.flatMap(({ mutants }) => mutants)).toHaveLength(1);
    const prepare = async (names: readonly string[], mostCopies: number) => {
      const files = names.map(testNamed);
      const tests = toRun.filter(({ file }) => files.includes(file));
      const preparation = await prepareRound(root, targets, tests, { say, mostCopies, settings });
      return preparation.map(({ kind, file }) => `${file} ${kind}`);
    };

    expect(await prepare(["a", "c", "d"], 8)).toEqual([
      "src/a.test.ts passing",
      "src/c.test.ts passing",
      "src/d.test.ts passing",
    ]);
    expect(await prepare(["b", "c", "d"], 2)).toHaveLength(3);
    expect(await prepare(["b"], 8)).toEqual(["src/b.test.ts passing"]);
    const running = (many: string) =>
      `Running the tests of the packages on the code as it is, in ${many}, to see which code each one runs.`;
    expect(said).toEqual([
      running(`${Math.min(3, availableParallelism())} copies`),
      running("2 copies"),
      running("1 copy"),
    ]);
  });
});

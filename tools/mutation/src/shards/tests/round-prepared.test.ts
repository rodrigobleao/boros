import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { findTestsOfChange, prepareRound } from "../../preparation/preparation.ts";
import type { Preparation, Round } from "../../runs/outcome.ts";
import { changedLines } from "../../shared/patch.ts";
import { settingsOf } from "../../shared/settings.ts";
import { LINE_WITH_TIME_OF_BREAKING } from "../../testing/mutation-tool.ts";
import { makeProject, patchOf, type Sample } from "../../testing/projects.ts";
import { namesCode } from "../../testing/shop.ts";
import { changeOfTwoPackages, STOCK_CODE_FILE } from "../../testing/two-packages.ts";
import { offeredIn } from "../../verdict/offer.ts";
import { tryAll } from "../round.ts";

vi.setConfig({ testTimeout: 120_000 });

const folder = mkdtempSync(join(tmpdir(), "boros-round-prepared-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const STOCK_TEST = "packages/stock/src/count.test.ts";
const STOCK_BROKEN_TEST = "packages/stock/src/broken.test.ts";

let projects = 0;

async function prepareWholeChange(sampleFor: (starts: string) => Sample) {
  const root = join(folder, `project-${++projects}`);
  const starts = join(folder, `starts-${projects}`);
  writeFileSync(starts, "");
  const sample = sampleFor(starts);
  makeProject(root, sample);
  const settings = settingsOf(root);
  const { targets } = offeredIn(root, changedLines(patchOf(sample)), settings);
  const insideARun = true;
  const mostCopies = 2;
  const { toRun } = findTestsOfChange(root, targets, settings, insideARun);
  const preparation = await prepareRound(root, targets, toRun, { say: () => {}, mostCopies, settings });

  const tryFile = async (file: string, given: Preparation | undefined) => {
    writeFileSync(starts, "");
    const said: string[] = [];
    const round = await tryAll(
      root,
      targets.filter((target) => target.file === file),
      {
        say: (line) => said.push(line),
        patience: { leastMs: 5_000, times: 4 },
        mostCopies,
        settings,
        insideARun,
        preparation: given,
      },
    );
    const started = readFileSync(starts, "utf8").split("\n").filter(Boolean).sort();
    return { ending: endingOf(round), started, said };
  };
  return { preparation, tryFile };
}

function endingOf({ outcomes, failing, unheld, notRun }: Round) {
  return {
    results: Object.fromEntries(
      outcomes.map(({ mutant, result }) => [`${mutant.file}:${mutant.line}`, result]),
    ),
    failing: failing.map(({ kind, file }) => `${file} ${kind}`),
    unheld,
    notRun,
  };
}

describe("a round over the second file of a change, given a preparation of the whole change", () => {
  it("ends as the one that prepares for itself, and starts no test file on the code as it is", async () => {
    const { preparation, tryFile } = await prepareWholeChange(changeOfTwoPackages);
    const given = await tryFile(STOCK_CODE_FILE, preparation);
    const byItself = await tryFile(STOCK_CODE_FILE, undefined);

    expect(given.ending).toEqual({
      results: {
        [`${STOCK_CODE_FILE}:2`]: "noticed",
        [`${STOCK_CODE_FILE}:5`]: "unnoticed",
        [`${STOCK_CODE_FILE}:8`]: "unjudged",
      },
      failing: [`${STOCK_BROKEN_TEST} failing`],
      unheld: [],
      notRun: ["packages/stock/src/served.test.ts"],
    });
    expect(byItself.ending).toEqual(given.ending);

    const onceBrokenAtTheTopAndOnceForEachWrongChange = [STOCK_TEST, STOCK_TEST, STOCK_TEST];
    expect(given.started).toEqual(onceBrokenAtTheTopAndOnceForEachWrongChange);
    expect(byItself.started).toEqual([
      STOCK_BROKEN_TEST,
      STOCK_BROKEN_TEST,
      STOCK_TEST,
      ...onceBrokenAtTheTopAndOnceForEachWrongChange,
    ]);
    const notNoticed = `Not noticed: ${STOCK_CODE_FILE}:5 the text "loose" emptied`;
    const timeOfBreaking = expect.stringMatching(LINE_WITH_TIME_OF_BREAKING);
    expect(given.said).toEqual([timeOfBreaking, notNoticed]);
    expect(byItself.said).toEqual([
      "Running the tests of the packages on the code as it is, in 2 copies, to see which code each one runs.",
      timeOfBreaking,
      notNoticed,
    ]);
  });

  it("names that file when no test fails with it broken at its top, as the one that prepares for itself", async () => {
    const { preparation, tryFile } = await prepareWholeChange((starts) => {
      const sample = changeOfTwoPackages(starts);
      const loadsWhateverHappens = `import { expect, it } from "vitest";
it("loads the file", async () => {
  expect(await import("./count.ts").catch(() => "broken")).toBeDefined();
});
`;
      return {
        ...sample,
        files: { ...sample.files, [STOCK_CODE_FILE]: namesCode(1), [STOCK_TEST]: loadsWhateverHappens },
      };
    });
    const given = await tryFile(STOCK_CODE_FILE, preparation);

    expect(given.ending).toMatchObject({
      results: { [`${STOCK_CODE_FILE}:1`]: "unheld" },
      unheld: [STOCK_CODE_FILE],
    });
    expect((await tryFile(STOCK_CODE_FILE, undefined)).ending).toEqual(given.ending);
  });

  it("fails, naming the test file, when the preparation says nothing of one that has to run", async () => {
    const { preparation, tryFile } = await prepareWholeChange(changeOfTwoPackages);
    const partial = preparation.filter(({ file }) => file !== STOCK_TEST);
    await expect(tryFile(STOCK_CODE_FILE, partial)).rejects.toThrow(
      `The preparation that this round was given says nothing of ${STOCK_TEST}, which has to run on the code as it is first.`,
    );
  });
});

describe("a round given a preparation in which one test file ran for two packages, each with its own runner", () => {
  const CART_CODE = "packages/cart/src/price.ts";
  const CART_TEST = "packages/cart/src/price.test.ts";
  const TOP_CODE = "src/top.ts";
  const passesOnlyWhereItsPackageSaysHow = `import { NAME0 } from "./price.ts";
it("holds the name", () => { expect(NAME0).toBe("name0"); });
`;
  const sample: Sample = {
    files: {
      "package.json": '{ "name": "top", "private": true, "type": "module" }\n',
      "mutation.json": '{ "sources": ["src/**", "packages/*/src/**"] }\n',
      [TOP_CODE]: namesCode(1),
      "src/top.test.ts": `import { expect, it } from "vitest";
import { NAME0 } from "./top.ts";
it("holds the name", () => { expect(NAME0).toBe("name0"); });
`,
      "packages/cart/package.json": '{ "name": "cart", "private": true, "type": "module" }\n',
      "packages/cart/vitest.config.ts": `import { defineConfig } from "vitest/config";
export default defineConfig({ test: { globals: true } });
`,
      [CART_CODE]: namesCode(2),
      [CART_TEST]: passesOnlyWhereItsPackageSaysHow,
    },
    vitestIn: ["", "packages/cart"],
    changed: [CART_CODE, TOP_CODE],
  };

  it("takes for each package what the test file did there", async () => {
    const { preparation, tryFile } = await prepareWholeChange(() => sample);
    expect(preparation.map(({ kind, file, inPackage }) => [inPackage, file, kind])).toEqual([
      ["packages/cart", CART_TEST, "passing"],
      ["", CART_TEST, "failing"],
      ["", "src/top.test.ts", "passing"],
    ]);
    const cart = await tryFile(CART_CODE, preparation);
    expect(cart.ending).toMatchObject({
      results: { [`${CART_CODE}:1`]: "noticed", [`${CART_CODE}:2`]: "unnoticed" },
      failing: [],
    });
    const top = await tryFile(TOP_CODE, preparation);
    expect(top.ending).toMatchObject({
      results: { [`${TOP_CODE}:1`]: "noticed" },
      failing: [`${CART_TEST} failing`],
    });
  });
});

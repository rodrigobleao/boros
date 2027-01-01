import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { takeKeptVerdicts } from "../../kept/taken-verdicts.ts";
import type { Preparation } from "../../runs/outcome.ts";
import { changedLines } from "../../shared/patch.ts";
import { settingsOf } from "../../shared/settings.ts";
import { keepAsNoticed, listWrongChangesOfPatch } from "../../testing/kept-in-folder.ts";
import { type HeldByReadFile, makeProjectWithReadFile } from "../../testing/project-with-read-file.ts";
import { addingAll, namesCode, PRICE, PRICE_TEST } from "../../testing/shop.ts";
import { offeredIn } from "../../verdict/offer.ts";
import { verdictOf } from "../../verdict/verdict.ts";
import {
  tryShareBesideKeptVerdicts,
  WORDS_BEFORE_KEPT_VERDICT_THAT_DIFFERS,
} from "../round-with-kept-verdicts.ts";

vi.setConfig({ testTimeout: 120_000 });

const top = mkdtempSync(join(tmpdir(), "boros-round-with-kept-"));
afterAll(() => rmSync(top, { recursive: true, force: true }));

type Trial = {
  readonly names: number;
  readonly kept: number;
  readonly held: HeldByReadFile;
  readonly heldOnceItDiffers?: HeldByReadFile;
  readonly files?: Readonly<Record<string, string>>;
  readonly insideARun?: boolean;
  readonly preparation?: Preparation;
};

async function tryWithKept({ names, kept, held, insideARun = false, ...trial }: Trial) {
  const { heldOnceItDiffers, files, preparation } = trial;
  const { root, folder, sayInReadFile } = makeProjectWithReadFile(top, names, held, files);
  const patch = addingAll(PRICE, namesCode(names));
  keepAsNoticed(root, folder, listWrongChangesOfPatch(root, patch).slice(0, kept), PRICE_TEST);
  const settings = settingsOf(root);
  const { targets: offered } = offeredIn(root, changedLines(patch), settings);
  const { left, ...verdicts } = takeKeptVerdicts({ root, patch, offered, settings, insideARun }, folder);
  const differences: string[] = [];
  const say = (line: string): void => {
    if (!line.startsWith(WORDS_BEFORE_KEPT_VERDICT_THAT_DIFFERS)) return;
    differences.push(line);
    if (heldOnceItDiffers !== undefined) sayInReadFile(heldOnceItDiffers);
  };
  const found = await tryShareBesideKeptVerdicts(
    root,
    left,
    { ...verdicts, offered },
    { excused: [], unkinded: [], lines: names, notTried: 0, takenAsKept: verdicts.taken.length },
    {
      say,
      patience: { leastMs: 5_000, times: 4 },
      settings,
      insideARun,
      preparation,
      preparedFolder: folder,
    },
  );
  const results = found.outcomes.map(({ mutant, result }) => `${mutant.line} ${result}`).sort();
  return { found, results, differences, passes: verdictOf(found).passes };
}

const TEST_THAT_FAILS = {
  "packages/shop/src/fails.test.ts": `import { expect, it } from "vitest";
it("fails", () => expect(1).toBe(2));
`,
};

describe("a kept verdict that differs at its first trial", () => {
  it("refuses nothing when the second trial notices it, and nothing is told as taken", async () => {
    const { found, results, differences, passes } = await tryWithKept({
      names: 4,
      kept: 3,
      held: "loads none",
      heldOnceItDiffers: 4,
      files: TEST_THAT_FAILS,
    });
    expect(differences).toHaveLength(1);
    expect(results).toEqual(["1 noticed", "2 noticed", "3 noticed", "4 unreached"]);
    expect(found.takenAsKept).toBe(0);
    expect(found.failing.map(({ file }) => file)).toEqual(["packages/shop/src/fails.test.ts"]);
    expect(passes).toBe(false);

    const withNothingOfItsOwn = await tryWithKept({
      names: 3,
      kept: 3,
      held: "loads none",
      heldOnceItDiffers: 3,
    });
    expect(withNothingOfItsOwn.differences).toHaveLength(1);
    expect(withNothingOfItsOwn.results).toEqual(["1 noticed", "2 noticed", "3 noticed"]);
    expect(withNothingOfItsOwn.passes).toBe(true);
  });

  it("is tried again with all that was taken on a preparation of their own, and not on the one of the shard", async () => {
    const reachesNothing: Preparation = [
      { kind: "passing", file: PRICE_TEST, inPackage: "packages/shop", ms: 1, reached: new Set() },
    ];
    const { results, differences, passes } = await tryWithKept({
      names: 2,
      kept: 2,
      held: 2,
      preparation: reachesNothing,
    });
    expect(differences).toHaveLength(1);
    expect([results, passes]).toEqual([["1 noticed", "2 noticed"], true]);
  });

  it("is one also when its file is held by no test, which is told only when that is so again", async () => {
    const other = await tryWithKept({ names: 2, kept: 2, held: "bears them broken", heldOnceItDiffers: 2 });
    expect(other.differences).toHaveLength(1);
    expect([other.results, other.found.unheld, other.passes]).toEqual([["1 noticed", "2 noticed"], [], true]);

    const same = await tryWithKept({ names: 3, kept: 2, held: "bears them broken" });
    expect(same.differences).toHaveLength(1);
    expect([same.results, same.found.unheld, same.passes]).toEqual([
      ["1 unheld", "2 unheld", "3 unheld"],
      [PRICE],
      false,
    ]);
  });
});

describe("a kept verdict that is tried anyway makes no difference", () => {
  it("when the tests go on for too long", async () => {
    const hangs = `import { it } from "vitest";
import * as names from "./price.ts";
while (Object.values(names).includes(""));
it("holds nothing", () => {});
`;
    const broken = `import { expect, it } from "vitest";
it("loads the names", async () => expect(await import("./price.ts")).toBeDefined());
`;
    const { found, results, differences, passes } = await tryWithKept({
      names: 2,
      kept: 2,
      held: 0,
      files: { [PRICE_TEST]: hangs, "packages/shop/src/loads.test.ts": broken },
    });
    expect(differences).toEqual([]);
    expect(results).toEqual([expect.stringMatching(/^[12] timed out$/)]);
    expect([found.takenAsKept, passes]).toEqual([1, true]);
  });

  it("when only a test that may not run here could judge it, and such a test is told once after another", async () => {
    const notRunHere = {
      "mutation.json": '{ "notInARun": ["**/served.test.ts"] }',
      "packages/shop/src/served.test.ts": 'import "./price.ts";\n',
    };
    const unjudged = await tryWithKept({
      names: 2,
      kept: 2,
      held: "loads none",
      files: notRunHere,
      insideARun: true,
    });
    expect(unjudged.differences).toEqual([]);
    expect(unjudged.results).toEqual([expect.stringMatching(/^[12] unjudged$/)]);
    expect([unjudged.found.takenAsKept, unjudged.passes]).toEqual([1, true]);

    const differing = await tryWithKept({
      names: 2,
      kept: 2,
      held: 0,
      files: notRunHere,
      insideARun: true,
    });
    expect(differing.differences).toHaveLength(1);
    expect(differing.found.notRun).toEqual(["packages/shop/src/served.test.ts"]);
  });
});

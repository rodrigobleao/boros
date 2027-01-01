import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { Mutant } from "../../mutants/mutant.ts";
import type { Target } from "../../runs/outcome.ts";
import type { Settings } from "../../shared/settings.ts";
import { findAllThatCouldBeTaken, keepAsNoticed } from "../../testing/kept-in-folder.ts";
import {
  CHANGED,
  NOTICED,
  NOTICING_TEST,
  PROJECT_TO_MARK,
  type TextOfEachFile,
  writeProjectInFolder,
} from "../../testing/project-to-mark.ts";
import { takeKeptVerdicts } from "../taken-verdicts.ts";

const top = mkdtempSync(join(tmpdir(), "boros-taken-"));
afterAll(() => rmSync(top, { recursive: true, force: true }));

const SETTINGS: Settings = {
  sources: ["packages/*/src/**"],
  tests: ["**/*.test.ts"],
  notTried: [],
  notCopied: [],
  notInARun: [],
  keptVerdicts: true,
};

const ROUND = "packages/cart/src/round.ts";
const SHELF = "packages/stock/src/shelf.ts";
const TEST_OF_STOCK = "packages/stock/src/shelf.test.ts";

const OTHER_TEST_OF_CART = "packages/cart/src/tests/other.test.ts";

const FILES: TextOfEachFile = {
  ...PROJECT_TO_MARK,
  [OTHER_TEST_OF_CART]: 'import { price } from "../price.ts";\nexport { price };\n',
  [TEST_OF_STOCK]: 'import { expect, it } from "vitest";\nit("is", () => expect(1).toBe(1));\n',
};

function wrongChange(others: Partial<Mutant> = {}): Mutant {
  return { ...NOTICED.mutant, line: 2, at: 40, shown: "made wrong", scope: -1, ...others };
}

const FIRST = wrongChange({ start: 38 });
const SECOND = wrongChange({ start: 39 });
const THIRD = wrongChange({ start: 40 });

function offerOf(...mutants: readonly Mutant[]): Target[] {
  return [...Map.groupBy(mutants, ({ file }) => file)].map(([file, ofFile]) => ({
    file,
    text: FILES[file] ?? "",
    mutants: ofFile,
  }));
}

function makeProject() {
  const inside = mkdtempSync(join(top, "project-"));
  const root = join(inside, "project");
  writeProjectInFolder(root, FILES);
  const folder = join(inside, "parts");
  const kept = join(folder, "noticed");
  const keep = (mutants: readonly Mutant[], noticedBy = NOTICING_TEST) =>
    keepAsNoticed(root, folder, mutants, noticedBy);
  const take = (offered: readonly Target[], settings = SETTINGS, insideARun = false) =>
    findAllThatCouldBeTaken({ root, patch: "", offered, settings, insideARun }, folder);
  return { root, folder, kept, keep, take };
}

function keepAlone({ kept, keep }: ReturnType<typeof makeProject>, mutant: Mutant) {
  keep([mutant]);
  const [mark = ""] = readdirSync(kept);
  const path = join(kept, mark);
  return { mark, path, written: readFileSync(path, "utf8") };
}

describe("the wrong changes of a change whose verdicts are kept", () => {
  it("are taken, and the others are left in their files, without a file that has none left", () => {
    const { keep, take } = makeProject();
    const ofOtherFile = wrongChange({ file: ROUND });
    keep([FIRST, THIRD, ofOtherFile, wrongChange({ start: 1 })]);
    const offered = offerOf(FIRST, SECOND, THIRD, ofOtherFile);
    expect(take(offered)).toEqual({
      taken: [FIRST, THIRD, ofOtherFile],
      left: [{ file: CHANGED, text: FILES[CHANGED], mutants: [SECOND] }],
    });
  });

  it("are taken in each package by a test of that package", () => {
    const { keep, take } = makeProject();
    const ofStock = wrongChange({ file: SHELF });
    keep([FIRST]);
    keep([ofStock], TEST_OF_STOCK);
    expect(take(offerOf(FIRST, ofStock))).toEqual({ taken: [FIRST, ofStock], left: [] });
  });

  it.each([
    ["file", { file: ROUND }],
    ["start", { start: 37 }],
    ["end", { end: 42 }],
    ["kind", { kind: "logic" }],
    ["replacement", { replacement: "<=" }],
  ] as const)("are told apart by their %s alone", (_, others) => {
    const { keep, take } = makeProject();
    const other = wrongChange({ start: 38, ...others });
    keep([FIRST]);
    const { taken, left } = take(offerOf(FIRST, other));
    expect(taken).toEqual([FIRST]);
    expect(left.flatMap(({ mutants }) => mutants)).toEqual([other]);
  });

  it("are all left when no folder is given, or the project turned it off", () => {
    const { root, keep, take } = makeProject();
    keep([FIRST]);
    const offered = offerOf(FIRST, SECOND);
    const nothingTaken = { taken: [], left: offered };
    expect(take(offered, { ...SETTINGS, keptVerdicts: false })).toEqual(nothingTaken);
    const offer = { root, patch: "", offered, settings: SETTINGS, insideARun: false };
    expect(takeKeptVerdicts(offer, undefined)).toEqual({ ...nothingTaken, triedAnyway: [] });
  });
});

describe("a kept verdict is dropped by a change", () => {
  it.each([
    ["the changed file", CHANGED],
    ["the test that noticed", NOTICING_TEST],
    ["a file that the changed file imports two steps away", "packages/cart/src/digits.ts"],
    ["a file that the test imports two steps away", "packages/cart/src/tools.ts"],
    ["the lock of the packages", "pnpm-lock.yaml"],
    ["the settings of the tests", "vitest.config.ts"],
  ])("of %s", (_, file) => {
    const { root, keep, take } = makeProject();
    keep([FIRST]);
    const offered = offerOf(FIRST);
    writeFileSync(join(root, file), `${FILES[file]}\n`);
    expect(take(offered)).toEqual({ taken: [], left: offered });
    writeFileSync(join(root, file), FILES[file] ?? "");
    expect(take(offered)).toEqual({ taken: [FIRST], left: [] });
  });

  it("and not by one of a file that neither of the two imports", () => {
    const { root, keep, take } = makeProject();
    keep([FIRST]);
    writeFileSync(join(root, "packages/cart/src/apart.ts"), "");
    expect(take(offerOf(FIRST)).taken).toEqual([FIRST]);
  });
});

describe("a kept verdict is not taken when the test that noticed", () => {
  it("is no longer named as a test by the settings, or is of another package", () => {
    const { keep, take } = makeProject();
    keep([FIRST]);
    keep([SECOND], TEST_OF_STOCK);
    const offered = offerOf(FIRST, SECOND);
    expect(take(offered).taken).toEqual([FIRST]);
    expect(take(offered, { ...SETTINGS, tests: ["**/*.spec.ts"] })).toEqual({ taken: [], left: offered });
  });

  it("may not run inside a run, where this call is", () => {
    const { keep, take } = makeProject();
    keep([FIRST]);
    const offered = offerOf(FIRST);
    const notInARun = { ...SETTINGS, notInARun: [NOTICING_TEST] };
    expect(take(offered, notInARun, true)).toEqual({ taken: [], left: offered });
    expect(take(offered, notInARun, false).taken).toEqual([FIRST]);
    expect(take(offered, SETTINGS, true).taken).toEqual([FIRST]);
  });

  it("is not there any more, while the verdicts by other tests are", () => {
    const { root, keep, take } = makeProject();
    const gone = "packages/cart/src/tests/gone.test.ts";
    writeFileSync(join(root, gone), FILES[NOTICING_TEST] ?? "");
    keep([FIRST], gone);
    keep([SECOND]);
    unlinkSync(join(root, gone));
    expect(take(offerOf(FIRST, SECOND)).taken).toEqual([SECOND]);
  });
});

describe("a kept file that is not a verdict is as if it were not there, and the one beside it is taken", () => {
  function takeBesideOne(spoil: (kept: ReturnType<typeof keepAlone>, folder: string) => void) {
    const project = makeProject();
    const alone = keepAlone(project, FIRST);
    project.keep([SECOND]);
    spoil(alone, project.kept);
    return project.take(offerOf(FIRST, SECOND, THIRD));
  }

  const ONLY_THE_ONE_BESIDE_IT = {
    taken: [SECOND],
    left: [{ file: CHANGED, text: FILES[CHANGED], mutants: [FIRST, THIRD] }],
  };

  it.each([
    ["is empty", () => ""],
    ["is cut short", (written: string) => written.slice(0, -1)],
    ["is other JSON", () => "null"],
    ["says more", (written: string) => written.replace(/\}$/, ',"more":1}')],
    ["says more of the wrong change", (written: string) => written.replace('{"file"', '{"line":2,"file"')],
    ["names no test", (written: string) => written.replace("noticedBy", "by")],
    ["names another test of the package", (written: string) => written.replace("price.test", "other.test")],
  ])("when it %s", (_, spoil) => {
    const result = takeBesideOne(({ path, written }) => {
      expect(spoil(written)).not.toBe(written);
      writeFileSync(path, spoil(written));
    });
    expect(result).toEqual(ONLY_THE_ONE_BESIDE_IT);
  });

  it("when its name is not the mark of what it holds, also when that is the mark of another one", () => {
    const withoutItsName = takeBesideOne(({ path, written }, kept) => {
      unlinkSync(path);
      writeFileSync(join(kept, "0".repeat(64)), written);
    });
    expect(withoutItsName).toEqual(ONLY_THE_ONE_BESIDE_IT);
    const underTheMarkOfTheThird = takeBesideOne(({ path, written }, kept) => {
      const markOfThird = keepAlone(makeProject(), THIRD).mark;
      unlinkSync(path);
      writeFileSync(join(kept, markOfThird), written);
    });
    expect(underTheMarkOfTheThird).toEqual(ONLY_THE_ONE_BESIDE_IT);
  });

  it("when it is a folder, or nobody may read it", () => {
    const asFolder = takeBesideOne(({ path }) => {
      unlinkSync(path);
      mkdirSync(path);
    });
    expect(asFolder).toEqual(ONLY_THE_ONE_BESIDE_IT);
    expect(takeBesideOne(({ path }) => chmodSync(path, 0o000))).toEqual(ONLY_THE_ONE_BESIDE_IT);
  });
});

describe("nothing is taken, and nothing fails", () => {
  const offered = offerOf(FIRST, SECOND);

  it("when the folder of the verdicts is missing, is a file, or may not be read", () => {
    const { folder, kept, keep, take } = makeProject();
    expect(take(offered)).toEqual({ taken: [], left: offered });
    mkdirSync(folder);
    writeFileSync(kept, "a file");
    expect(take(offered)).toEqual({ taken: [], left: offered });
    unlinkSync(kept);
    keep([FIRST]);
    chmodSync(kept, 0o000);
    try {
      expect(take(offered)).toEqual({ taken: [], left: offered });
    } finally {
      chmodSync(kept, 0o755);
    }
    expect(take(offered).taken).toEqual([FIRST]);
  });

  it("when a file that a verdict rests on may not be read, so that no mark can be made", () => {
    const { root, keep, take } = makeProject();
    keep([FIRST]);
    chmodSync(join(root, "packages/cart/src/digits.ts"), 0o000);
    expect(take(offered)).toEqual({ taken: [], left: offered });
  });
});

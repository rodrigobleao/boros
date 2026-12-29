import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { type ChangedLines, changedLines, readPatch } from "../../shared/patch.ts";
import { settingsOf } from "../../shared/settings.ts";
import { addingAll, HERE, writeIn } from "../../testing/shop.ts";
import {
  countIn,
  isNotRead,
  isTried as isTriedIn,
  limited,
  type Offered,
  offeredIn as offeredOf,
  touchedBy,
} from "../offer.ts";

/** What this repository says of itself: the samples below are named as its own files are. */
const SETTINGS = settingsOf(HERE);
const isTried = (file: string): boolean => isTriedIn(file, SETTINGS);
const offeredIn = (root: string, lines: ChangedLines): Offered => offeredOf(root, lines, SETTINGS);

const root = mkdtempSync(join(tmpdir(), "boros-offer-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("the code that is tried", () => {
  it("is the sources of the packages and of the tools, however deep", () => {
    expect(isTried("packages/kernel/src/plan/risk.ts")).toBe(true);
    expect(isTried("packages/adapters/workspace-git/src/reading/patch.ts")).toBe(true);
    expect(isTried("tools/mutation/src/cli.ts")).toBe(true);
  });

  it("is not the tests, what only they use, the declarations of types, or the checks run by hand", () => {
    expect(isTried("packages/kernel/src/plan/tests/risk.test.ts")).toBe(false);
    expect(isTried("packages/kernel/src/testing/walk.ts")).toBe(false);
    expect(isTried("tools/mutation/src/testing/shop.ts")).toBe(false);
    expect(isTried("packages/cli/src/fixtures/sample.ts")).toBe(false);
    expect(isTried("packages/api/src/types.d.ts")).toBe(false);
    expect(isTried("packages/adapters/runtime-claude/src/smoke/smoke-tools.ts")).toBe(false);
  });

  it("is nothing outside the sources: not a document, not a setting, not a script of another kind", () => {
    expect(isTried("docs/architecture.md")).toBe(false);
    expect(isTried("vitest.config.ts")).toBe(false);
    expect(isTried("packages/cli/bin/boros.mjs")).toBe(false);
    expect(isTried("packages/cli/skills/review.md")).toBe(false);
    expect(isTried("lint-rules/fixtures/kernel/kernel.good.ts")).toBe(false);
    expect(isTried("src/loose.ts")).toBe(false);
    expect(isTried("packages/cli/src/data.json")).toBe(false);
  });
});

describe("the code of a project that is not read", () => {
  it("is what is written in JavaScript, or in a file of TypeScript of another kind, among the sources", () => {
    for (const kind of ["js", "mjs", "cjs", "jsx", "tsx", "mts", "cts"]) {
      expect(isNotRead(`packages/api/src/page.${kind}`, SETTINGS)).toBe(true);
    }
    expect(isNotRead("packages/api/src/page.ts", SETTINGS)).toBe(false);
    expect(isNotRead("packages/api/src/page.json", SETTINGS)).toBe(false);
    expect(isNotRead("packages/api/src/page.js.map", SETTINGS)).toBe(false);
  });

  it("is nothing outside the sources, no test, and nothing that only the tests use", () => {
    expect(isNotRead("packages/cli/bin/boros.mjs", SETTINGS)).toBe(false);
    expect(
      isNotRead("packages/api/src/page.test.ts", { ...SETTINGS, tests: ["**/*.test.ts", "**/*.test.js"] }),
    ).toBe(false);
    expect(
      isNotRead("packages/api/src/page.test.js", { ...SETTINGS, tests: ["**/*.test.ts", "**/*.test.js"] }),
    ).toBe(false);
    expect(isNotRead("packages/jobs/src/testing/silent.mjs", SETTINGS)).toBe(false);
  });
});

const CLOCK = [
  "export function start(tick: () => void): () => void {",
  "  const timer = setInterval(tick, 1000);",
  "  // unobservable: duration: the timer only keeps the program from ending late",
  "  timer.unref();",
  "  return () => clearInterval(timer);",
  "}",
  "// unobservable: fence: nothing on the next line can go wrong",
  "export type Stop = () => void;",
  "",
].join("\n");

writeIn(root, "packages/shop/src/clock.ts", CLOCK);
writeIn(root, "packages/shop/src/alpha.ts", 'export const NAME = "alpha";\n');
writeIn(root, "packages/shop/src/types.ts", "export type Price = number;\n");
writeIn(root, "packages/shop/src/alpha.test.ts", 'export const NAME = "a test";\n');
writeIn(root, "README.md", 'const words = "not code";\n');

function patchOf(...files: readonly [string, string][]): string {
  return files.map(([file, text]) => addingAll(file, text)).join("");
}

describe("what a change offers", () => {
  const patch = patchOf(
    ["packages/shop/src/clock.ts", CLOCK],
    ["packages/shop/src/alpha.ts", 'export const NAME = "alpha";\n'],
    ["packages/shop/src/types.ts", "export type Price = number;\n"],
    ["packages/shop/src/alpha.test.ts", 'export const NAME = "a test";\n'],
    ["packages/shop/src/gone.ts", 'export const NAME = "gone";\n'],
    ["README.md", 'const words = "not code";\n'],
  );
  const offered = offeredIn(root, changedLines(patch));

  it("is the wrong changes of each file that holds code to try and is still there, in the order of the names", () => {
    expect(offered.targets.map((target) => target.file)).toEqual([
      "packages/shop/src/alpha.ts",
      "packages/shop/src/clock.ts",
    ]);
    expect(offered.targets[0]?.text).toBe('export const NAME = "alpha";\n');
    expect(offered.targets[0]?.mutants.map((mutant) => mutant.shown)).toEqual(['the text "alpha" emptied']);
  });

  it("leaves out the lines that say no test can see them go wrong, and names them with their reasons", () => {
    expect(offered.excused).toEqual([
      {
        file: "packages/shop/src/clock.ts",
        line: 4,
        reason: "duration: the timer only keeps the program from ending late",
      },
    ]);
    const tried = offered.targets[1]?.mutants.map((mutant) => `${mutant.line} ${mutant.shown}`);
    expect(tried).toEqual(["2 `1000` not handed to `setInterval`"]);
  });

  it("counts the lines that offer a wrong change, the ones left out among them, and no line that offers none", () => {
    expect(offered.lines).toBe(3);
  });

  it("is only the lines that the change touches", () => {
    const some =
      "--- a/packages/shop/src/clock.ts\n+++ b/packages/shop/src/clock.ts\n@@ -4,0 +4 @@\n+  timer.unref();\n";
    expect(offeredIn(root, changedLines(some))).toEqual({
      targets: [],
      excused: [
        {
          file: "packages/shop/src/clock.ts",
          line: 4,
          reason: "duration: the timer only keeps the program from ending late",
        },
      ],
      unkinded: [],
      lines: 1,
    });
    expect(offeredIn(root, changedLines(""))).toEqual({ targets: [], excused: [], unkinded: [], lines: 0 });
  });
});

describe("a round that may try only so many", () => {
  const code = Array.from({ length: 6 }, (_, index) => `export const WORD${index} = "word${index}";`).join(
    "\n",
  );
  writeIn(root, "packages/shop/src/words.ts", `${code}\n`);
  writeIn(root, "packages/shop/src/more.ts", 'export const A = "a";\nexport const B = "b";\n');
  const patch = patchOf(
    ["packages/shop/src/words.ts", `${code}\n`],
    ["packages/shop/src/more.ts", 'export const A = "a";\nexport const B = "b";\n'],
  );
  const { targets } = offeredIn(root, changedLines(patch));

  it("counts the wrong changes of all the files together", () => {
    expect(countIn(targets)).toBe(8);
    expect(countIn([])).toBe(0);
  });

  it("keeps that many, spread evenly over all the files, and drops a file that is left with none", () => {
    const four = limited(targets, 4);
    expect(four.map((target) => [target.file, target.mutants.map((mutant) => mutant.line)])).toEqual([
      ["packages/shop/src/more.ts", [1]],
      ["packages/shop/src/words.ts", [1, 3, 5]],
    ]);
    expect(limited(targets, 1).map((target) => target.file)).toEqual(["packages/shop/src/more.ts"]);
  });

  it("keeps them all when they are no more than that", () => {
    expect(limited(targets, 8)).toEqual(targets);
    expect(limited(targets, 100)).toEqual(targets);
  });
});

describe("a file of a change that cannot be looked at", () => {
  it("fails the offer, and is not taken for a file that is gone", () => {
    const looped = mkdtempSync(join(tmpdir(), "boros-offer-looped-"));
    mkdirSync(join(looped, "packages/shop/src"), { recursive: true });
    symlinkSync("loop.ts", join(looped, "packages/shop/src/loop.ts"));
    const patch = addingAll("packages/shop/src/loop.ts", 'export const NAME = "loop";\n');

    try {
      expect(() => offeredIn(looped, changedLines(patch))).toThrow("ELOOP");
    } finally {
      rmSync(looped, { recursive: true, force: true });
    }
  });
});

describe("what a change touches", () => {
  const removing = (file: string, count: number) =>
    `--- a/${file}\n+++ b/${file}\n@@ -1,${count + 1} +1 @@\n keep\n${"-gone\n".repeat(count)}`;

  it("counts the lines of code it adds and takes out, and the test files it touches, apart from all else", () => {
    const patch = [
      addingAll("packages/shop/src/alpha.ts", "a();\nb();\n"),
      removing("packages/shop/src/clock.ts", 3),
      removing("packages/shop/src/gone.ts", 2),
      addingAll("packages/shop/src/alpha.test.ts", "x\n"),
      removing("packages/shop/src/clock.test.ts", 1),
      addingAll("README.md", "words\n"),
      removing("docs/old.md", 4),
      removing("packages/shop/src/testing/help.ts", 5),
    ].join("");
    expect(touchedBy(readPatch(patch), SETTINGS)).toEqual({ codeAdded: 2, codeRemoved: 5, testFiles: 2 });
  });

  it("is nothing for no change", () => {
    expect(touchedBy(readPatch(""), SETTINGS)).toEqual({ codeAdded: 0, codeRemoved: 0, testFiles: 0 });
  });
});

describe("a line that says no test can see it go wrong and names no kind", () => {
  const code = '// unobservable: the reason names no kind\nexport const NAME = "loose";\n';
  writeIn(root, "packages/shop/src/loose.ts", code);
  const offered = offeredIn(root, changedLines(patchOf(["packages/shop/src/loose.ts", code])));

  it("is named apart, and excuses nothing: the line below it is tried like any other", () => {
    expect(offered.unkinded).toEqual([
      { file: "packages/shop/src/loose.ts", line: 2, reason: "the reason names no kind" },
    ]);
    expect(offered.excused).toEqual([]);
    expect(offered.targets[0]?.mutants.map((mutant) => mutant.shown)).toEqual(['the text "loose" emptied']);
  });
});

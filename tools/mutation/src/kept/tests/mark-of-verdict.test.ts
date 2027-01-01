import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { Reader } from "../../mutants/source.ts";
import {
  CHANGED,
  markInNewFolder,
  NOTICED,
  NOTICING_TEST,
  PROJECT_TO_MARK,
  writeProjectInFolder,
} from "../../testing/project-to-mark.ts";
import { markVerdicts } from "../mark-of-verdict.ts";

const folder = mkdtempSync(join(tmpdir(), "boros-marks-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const MARKED = { kind: "marked", mark: expect.stringMatching(/^[0-9a-f]{64}$/) };

const before = markInNewFolder();

function addLineTo(file: string): Record<string, string> {
  return { [file]: `${PROJECT_TO_MARK[file]}\n` };
}

describe("the mark of a verdict", () => {
  it("is a sha256 in hex, found with no package of the project installed", () => {
    expect(before).toEqual(MARKED);
  });

  it("is the same for the same project in another folder", () => {
    const [here, there] = ["here", "a folder of another name"].map((name) => {
      const root = join(folder, name);
      writeProjectInFolder(root, PROJECT_TO_MARK);
      return markVerdicts(root, { notCopied: [] }, [NOTICED]);
    });
    expect(here).toEqual([before]);
    expect(there).toEqual([before]);
  });

  it.each([
    ["the changed file", CHANGED],
    ["the test that noticed it", NOTICING_TEST],
    ["a file that the changed file imports", "packages/cart/src/round.ts"],
    ["a file two steps away from the changed file", "packages/cart/src/digits.ts"],
    ["a file that the test imports", "packages/cart/src/bench.ts"],
    ["a file two steps away from the test", "packages/cart/src/tools.ts"],
    ["a file reached by the name of a package of the workspace", "packages/stock/src/count.ts"],
    ["a file that such a file imports", "packages/stock/src/shelf.ts"],
    ["the lock of the packages", "pnpm-lock.yaml"],
    ["the settings of the tests", "vitest.config.ts"],
    ["a file that the settings import", "vitest.limits.ts"],
    ["the set-up file that the settings name", "vitest.seed.ts"],
    ["a file that the set-up file imports", "seeds/one.ts"],
  ])("is another one after an edit of %s", (_what, file) => {
    const after = markInNewFolder(addLineTo(file));
    expect(after).toEqual(MARKED);
    expect(after).not.toEqual(before);
  });

  it.each([
    ["the file", { file: "packages/cart/src/round.ts" }],
    ["the start", { start: 39 }],
    ["the end", { end: 42 }],
    ["the kind", { kind: "sign" as const }],
    ["the replacement", { replacement: "<" }],
  ])("is another one for a wrong change that differs in %s", (_what, other) => {
    const after = markInNewFolder({}, { ...NOTICED, mutant: { ...NOTICED.mutant, ...other } });
    expect(after).toEqual(MARKED);
    expect(after).not.toEqual(before);
  });

  it("is another one for each of two tests that rest on the same files", () => {
    const other = "packages/cart/src/tests/other.test.ts";
    const files = {
      [NOTICING_TEST]: `import "../price.ts";\nimport "./other.test.ts";\n`,
      [other]: `import "../price.ts";\nimport "./price.test.ts";\n`,
    };
    const byOne = markInNewFolder(files);
    const byOther = markInNewFolder(files, { ...NOTICED, noticedBy: other });
    expect([byOne, byOther]).toEqual([MARKED, MARKED]);
    expect(byOne).not.toEqual(byOther);
  });

  it("is another one when an import leads to another file that holds the same", () => {
    const same = "packages/stock/src/same/count.ts";
    const files = {
      [same]: "export const STOCK = 2;\n",
      "packages/stock/src/count.ts": "export const STOCK = 2;\n",
    };
    const leadingTo = (target: string) =>
      markInNewFolder({
        ...files,
        "packages/stock/package.json": JSON.stringify({ name: "@shop/stock", exports: { "./*": target } }),
      });
    expect(leadingTo("./src/same/*")).toEqual(MARKED);
    expect(leadingTo("./src/same/*")).not.toEqual(leadingTo("./src/*"));
  });

  it.each([
    ["a file that neither of the two imports", "packages/cart/src/apart.ts"],
    ["the package file at the root", "package.json"],
  ])("stays as it was after an edit of %s", (_what, file) => {
    expect(markInNewFolder(addLineTo(file))).toEqual(before);
  });

  it("stays as it was after an edit of a mock, when nothing it rests on may load mocks", () => {
    const mock = "packages/cart/src/__mocks__/round.ts";
    expect(markInNewFolder({ [mock]: "" })).toEqual(before);
  });

  it("holds no other file than the mocks when the test may load mocks", () => {
    const mocking = { [NOTICING_TEST]: `${PROJECT_TO_MARK[NOTICING_TEST]}vi.mock("vitest");\n` };
    const withMocks = markInNewFolder(mocking);
    expect(withMocks).toEqual(MARKED);
    expect(markInNewFolder({ ...mocking, ...addLineTo("packages/cart/src/apart.ts") })).toEqual(withMocks);
  });

  it("holds the settings that are nearest to the package, and not those above them", () => {
    const nearest = {
      "packages/cart/vite.config.ts": 'export default { test: { setupFiles: "./setup.ts" } };\n',
    };
    const withNearest = markInNewFolder({ ...nearest, "packages/cart/setup.ts": "" });
    expect(withNearest).toEqual(MARKED);
    expect(withNearest).not.toEqual(before);
    expect(markInNewFolder({ ...nearest, "packages/cart/setup.ts": "\n" })).not.toEqual(withNearest);
    expect(
      markInNewFolder({ ...nearest, "packages/cart/setup.ts": "", ...addLineTo("vitest.config.ts") }),
    ).toEqual(withNearest);
  });

  it("is found for a project that has no settings of its tests", () => {
    expect(markInNewFolder({}, NOTICED, ["vitest.config.ts"])).toEqual(MARKED);
  });

  it("ends at files that import each other in a circle, and holds each of them", () => {
    const circle = {
      "packages/cart/src/round.ts": 'export { round } from "./digits.ts";\nimport "./price.ts";\n',
      "packages/cart/src/digits.ts": 'import "./round.ts";\nexport const round = Math.round;\n',
    };
    const inCircle = markInNewFolder(circle);
    expect(inCircle).toEqual(MARKED);
    for (const [file, text] of Object.entries(circle))
      expect(markInNewFolder({ ...circle, [file]: `${text}\n` })).not.toEqual(inCircle);
  });

  it("leaves out what no copy of the project takes", () => {
    const root = join(folder, "with a second copy inside");
    writeProjectInFolder(root, PROJECT_TO_MARK);
    writeProjectInFolder(root, { "data/package.json": '{ "name": "@shop/stock" }\n' });
    expect(markVerdicts(root, { notCopied: ["data"] }, [NOTICED])).toEqual([before]);
    expect(markVerdicts(root, { notCopied: [] }, [NOTICED])).not.toEqual([before]);
  });
});

describe("the marks of one call", () => {
  it("are given in the order asked, with each file read once for all of them and the compiler ended", () => {
    const root = join(folder, "many");
    writeProjectInFolder(root, PROJECT_TO_MARK);
    const reading = vi.spyOn(Reader.prototype, "read");
    const closing = vi.spyOn(Reader.prototype, "close");
    try {
      const other = { ...NOTICED, mutant: { ...NOTICED.mutant, start: 1 } };
      const marks = markVerdicts(root, { notCopied: [] }, [NOTICED, other, NOTICED]);
      expect(marks).toEqual([before, markVerdicts(root, { notCopied: [] }, [other])[0], before]);
      const read = reading.mock.calls.map(([, name]) => name);
      const ofFirstCall = read.slice(0, read.length / 2);
      expect(ofFirstCall).toHaveLength(12);
      expect(new Set(ofFirstCall).size).toBe(12);
      expect(closing).toHaveBeenCalledTimes(2);
    } finally {
      reading.mockRestore();
      closing.mockRestore();
    }
  });
});

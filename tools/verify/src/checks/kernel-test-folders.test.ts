import { describe, expect, it } from "vitest";
import type { Finding } from "../finding.ts";
import { isSourcePath } from "../repository-files.ts";
import { kernelTestFolderFindings } from "./kernel-test-folders.ts";

type TextOfEachPath = Record<string, string>;

function findingsOfPaths(textOfEachPath: TextOfEachPath): Finding[] {
  const files = Object.entries(textOfEachPath).map(([path, text]) => ({ path, text }));
  return kernelTestFolderFindings(
    files.map(({ path }) => path),
    files.filter(({ path }) => isSourcePath(path)),
  );
}

function findingsOfKernel(textOfEachFile: TextOfEachPath): Finding[] {
  return findingsOfPaths(
    Object.fromEntries(
      Object.entries(textOfEachFile).map(([name, text]) => [`packages/kernel/src/${name}`, text]),
    ),
  );
}

describe("the folders of the tests of the kernel", () => {
  it("are let through when each test is in tests inside the folder of what it tests, beside the data it reads", () => {
    expect(
      findingsOfKernel({
        "index.ts": 'export * from "./work/risk.ts";\n',
        "tests/index.test.ts": 'import "../index.ts";\n',
        "work/risk.ts": 'import "../scheduling/open.ts";\n',
        "scheduling/open.ts": 'import "../work/risk.ts";\n',
        "work/tests-of-risk.ts": "",
        "work/tests/risk.test.ts": 'import "../risk.ts";\nreadFileSync("paths.txt");\n',
        "work/tests/paths.txt": "",
        "work/ladder/rung.ts": "",
        "work/ladder/tests/rung.test.ts": 'import rungs from "./rungs.json";\n',
        "work/ladder/tests/rungs.json": "[]",
      }),
    ).toEqual([]);
  });

  it("are not read outside the source of the kernel", () => {
    expect(
      findingsOfPaths({
        "packages/kernel/src/index.ts": "",
        "packages/kernel/smoke.test.ts": "",
        "packages/jobs/src/stop.test.ts": "",
        "packages/jobs/src/tests/stop.ts": "",
        "vendor/packages/kernel/src/work/risk.test.ts": "",
      }),
    ).toEqual([]);
  });

  it("are refused when there is no file to read, since the check would have read nothing", () => {
    expect(findingsOfPaths({ "packages/jobs/src/stop.test.ts": "" })).toEqual([
      {
        rule: "boros/check-matched-nothing",
        where: "packages/kernel/src/**",
        problem:
          "The check boros/kernel-test-folder found no file to read, so it would pass having read nothing.",
        fix: "Run the rules from the root of the repository, or correct which files the check reads in tools/verify.",
      },
    ]);
  });
});

describe("a test of the kernel", () => {
  it.each([
    ["beside its source", "work/risk.test.ts", "work/tests"],
    ["beside a loose file", "index.test.ts", "tests"],
    ["beside its source in a deeper folder", "work/ladder/rung.test.ts", "work/ladder/tests"],
    ["in a folder inside tests", "work/tests/deep/risk.test.ts", "work/tests"],
    ["in a second tests inside tests", "work/tests/tests/risk.test.ts", "work/tests"],
    ["in a folder whose name only ends in tests", "work/old-tests/risk.test.ts", "work/old-tests/tests"],
    ["in a folder whose name only starts with tests", "work/tests-old/risk.test.ts", "work/tests-old/tests"],
    ["in a folder whose name only starts with testing", "testing-old/walk.test.ts", "testing-old/tests"],
    ["in scenarios, which the kernel does not have", "scenarios/night.test.ts", "scenarios/tests"],
    ["in a testing that is not the one of the package", "work/testing/walk.test.ts", "work/testing/tests"],
  ])("is refused %s, with the folder to move it to", (_, name, folderToMoveItTo) => {
    expect(findingsOfKernel({ [name]: "" })).toEqual([
      {
        rule: "boros/kernel-test-folder",
        where: `packages/kernel/src/${name}`,
        problem:
          "It is a test, and it is neither in testing nor directly in the folder tests of what it tests.",
        fix: `Move it to packages/kernel/src/${folderToMoveItTo}.`,
      },
    ]);
  });
});

describe("a folder of tests of the kernel", () => {
  it("holds only tests and the data that a test beside them reads, so a source file in it is refused", () => {
    const refused = {
      rule: "boros/kernel-test-folder",
      problem: "It is among tests, and it is neither a test nor data that a test beside it names.",
      fix: "Move code that helps tests to testing, any other code to the folder of its subject, and data beside the test that reads it. Delete data that no test reads.",
    };

    expect(
      findingsOfKernel({
        "work/tests/risk.test.ts": 'import "./risk.ts";\nimport "./read.json";\n',
        "work/tests/risk.ts": 'readFileSync("unread.json");\n',
        "work/tests/read.json": "{}",
        "work/tests/unread.json": "{}",
        "work/tests/deep/state.ts": "",
        "policy/tests/policy.test.ts": 'import "../../work/tests/unread.json";\n',
      }),
    ).toEqual([
      { ...refused, where: "packages/kernel/src/work/tests/risk.ts" },
      { ...refused, where: "packages/kernel/src/work/tests/unread.json" },
      { ...refused, where: "packages/kernel/src/work/tests/deep/state.ts" },
    ]);
  });
});

describe("what the rule of the tests of the kernel leaves alone", () => {
  it("is testing, where a test may be beside what it tests and any file in any folder", () => {
    expect(
      findingsOfKernel({
        "testing/walk.ts": "",
        "testing/walk.test.ts": "",
        "testing/deep/walk.test.ts": "",
        "testing/tests/walk.ts": "",
        "testing/tests/notes.md": "",
      }),
    ).toEqual([]);
  });

  it("is how many source files a folder has, what the folder is called, and a loose file", () => {
    const manySources = Array.from({ length: 50 }, (_, index) => [`shared/file-${index}.ts`, ""]);

    expect(
      findingsOfKernel({ ...Object.fromEntries(manySources), "pricing/price.ts": "", "notes.md": "" }),
    ).toEqual([]);
  });
});

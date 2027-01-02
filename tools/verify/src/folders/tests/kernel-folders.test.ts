import { describe, expect, it } from "vitest";
import type { Finding } from "../../finding.ts";
import { isSourcePath } from "../../repository-files.ts";
import { importsOfSourceFile } from "../../shared/imports.ts";
import { withTypeScriptParser } from "../../typescript-parser.ts";
import { kernelFolderFindings } from "../kernel-folders.ts";

const FOLDERS_WITH_THEIR_ROW = [
  { folder: "effects", row: 1 },
  { folder: "scheduling", row: 1 },
  { folder: "decide", row: 2 },
  { folder: "evolve", row: 2 },
  { folder: "retry", row: 3 },
  { folder: "state", row: 4 },
  { folder: "comparison", row: 5 },
  { folder: "policy", row: 5 },
  { folder: "plan", row: 6 },
  { folder: "envelope", row: 7 },
  { folder: "keys", row: 7 },
  { folder: "shared", row: 8 },
];

const NEW_FOLDER =
  "A subject that has no folder gets one, with a place in the order at the top of tools/verify/src/folders/kernel-folders.ts and a line in the map of docs/architecture.md.";

type TextOfEachPath = Record<string, string>;

function findingsOfPaths(textOfEachPath: TextOfEachPath): Finding[] {
  return withTypeScriptParser((parseSourceFile) => {
    const files = Object.entries(textOfEachPath)
      .filter(([path]) => isSourcePath(path))
      .map(([path, text]) => parseSourceFile(path, text));
    return kernelFolderFindings(Object.keys(textOfEachPath), files, files.flatMap(importsOfSourceFile));
  });
}

function findingsOfKernel(textOfEachFile: TextOfEachPath): Finding[] {
  return findingsOfPaths(
    Object.fromEntries(
      Object.entries(textOfEachFile).map(([name, text]) => [`packages/kernel/src/${name}`, text]),
    ),
  );
}

function importEach(specifiers: readonly string[]): string {
  return specifiers.map((specifier) => `import "${specifier}";\n`).join("");
}

function importFromEachFolder(wayUp: string): string {
  return importEach(FOLDERS_WITH_THEIR_ROW.map(({ folder }) => `${wayUp}${folder}/${folder}.ts`));
}

function emptyFilesIn(folder: string, count: number): TextOfEachPath {
  return Object.fromEntries(
    Array.from({ length: count }, (_, index) => [`${folder}/file-${index + 1}.ts`, ""]),
  );
}

describe("the folders of the kernel", () => {
  it("are let through when each file is in a folder of the list, imports downwards and has its tests in place", () => {
    const sources = FOLDERS_WITH_THEIR_ROW.map(({ folder, row }) => [
      `${folder}/${folder}.ts`,
      importEach([
        "zod",
        "./beside.ts",
        ...FOLDERS_WITH_THEIR_ROW.filter((other) => other.row > row).map(
          (other) => `../${other.folder}/${other.folder}.ts`,
        ),
      ]),
    ]);

    expect(
      findingsOfKernel({
        ...Object.fromEntries(sources),
        "index.ts": importFromEachFolder("./"),
        "plan/tests-of-risk.ts": "",
        "plan/tests/risk.test.ts": `${importFromEachFolder("../../")}readFileSync("paths.txt");\n`,
        "plan/tests/paths.txt": "",
        "scenarios/stream.test.ts": importEach(["../index.ts"]) + importFromEachFolder("../"),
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
        "vendor/packages/kernel/src/plan/risk.test.ts": "",
      }),
    ).toEqual([]);
  });

  it("are refused when there is no file to read, since the check would have read nothing", () => {
    expect(findingsOfPaths({ "packages/jobs/src/stop.test.ts": "" })).toEqual([
      {
        rule: "boros/check-matched-nothing",
        where: "packages/kernel/src/**",
        problem: "The check boros/kernel-folder found no file to read, so it would pass having read nothing.",
        fix: "Run the rules from the root of the repository, or correct which files the check reads in tools/verify.",
      },
    ]);
  });
});

describe("a file of the kernel that is out of the listed folders", () => {
  it("is refused when it is loose and not index.ts, a test too", () => {
    const refused = {
      rule: "boros/kernel-folder",
      problem: "It is loose in packages/kernel/src/, where only index.ts may be.",
      fix: `Move it into the folder of its subject, and a test into the folder tests inside that one. ${NEW_FOLDER}`,
    };

    expect(findingsOfKernel({ "index.ts": "", "ports.ts": "", "index.test.ts": "" })).toEqual([
      { ...refused, where: "packages/kernel/src/ports.ts" },
      { ...refused, where: "packages/kernel/src/index.test.ts" },
    ]);
  });

  it("is refused in a folder that is not in the list, whatever the file is", () => {
    const refused = {
      rule: "boros/kernel-folder",
      problem: "It is in work, which is not in the list of the folders of the kernel.",
      fix: `Move it into the folder of its subject. ${NEW_FOLDER}`,
    };

    expect(findingsOfKernel({ "work/state.ts": "", "work/tests/state.test.ts": "" })).toEqual([
      { ...refused, where: "packages/kernel/src/work/state.ts" },
      { ...refused, where: "packages/kernel/src/work/tests/state.test.ts" },
    ]);
  });
});

describe("the order of the folders of the kernel", () => {
  it.each([
    ["an import upwards", "state", "../evolve/evolve.ts", "evolve"],
    ["an import between two folders of a row", "decide", "../evolve/evolve.ts", "evolve"],
    ["an import of index.ts", "effects", "../index.ts", "index.ts"],
    ["an import of what helps tests", "effects", "../testing/walk.ts", "testing"],
  ])("refuses %s, at its line", (_, folder, specifier, imported) => {
    expect(findingsOfKernel({ [`${folder}/one.ts`]: importEach(["../shared/ids.ts", specifier]) })).toEqual([
      {
        rule: "boros/kernel-folder",
        where: `packages/kernel/src/${folder}/one.ts:2`,
        problem: `It imports ${specifier}, and ${imported} is not below ${folder} in the order of the folders, which docs/architecture.md shows.`,
        fix: `Import only from ${folder} and from the folders below. Move the code that both files need into a folder below the two, or move this file into a folder above the one it imports.`,
      },
    ]);
  });

  it.each(FOLDERS_WITH_THEIR_ROW)(
    "refuses in $folder each folder that is not below it",
    ({ folder, row }) => {
      const linesRefused = FOLDERS_WITH_THEIR_ROW.flatMap((other, index) =>
        other.row <= row && other.folder !== folder ? [index + 1] : [],
      );

      expect(
        findingsOfKernel({ [`${folder}/one.ts`]: importFromEachFolder("../") }).map(({ where }) => where),
      ).toEqual(linesRefused.map((line) => `packages/kernel/src/${folder}/one.ts:${line}`));
    },
  );
});

describe("the size of a folder of the kernel", () => {
  it("is refused past 20 source files, tests left out", () => {
    const tests = { "state/tests/state.test.ts": "" };

    expect(findingsOfKernel({ ...emptyFilesIn("state", 20), ...tests })).toEqual([]);
    expect(findingsOfKernel({ ...emptyFilesIn("state", 21), ...tests })).toEqual([
      {
        rule: "boros/kernel-folder",
        where: "packages/kernel/src/state",
        problem:
          "It has 21 source files, and the limit is 20: file-1.ts, file-2.ts, file-3.ts, file-4.ts, file-5.ts, file-6.ts, file-7.ts, file-8.ts, file-9.ts, file-10.ts, file-11.ts, file-12.ts, file-13.ts, file-14.ts, file-15.ts, file-16.ts, file-17.ts, file-18.ts, file-19.ts, file-20.ts, file-21.ts.",
        fix: `Move the files of another subject into the folder of that subject. ${NEW_FOLDER}`,
      },
    ]);
  });

  it("is refused in shared past the 9 source files that the kernel has there, which is more than the other packages may have", () => {
    expect(findingsOfKernel(emptyFilesIn("shared", 9))).toEqual([]);
    expect(findingsOfKernel(emptyFilesIn("shared", 10))).toEqual([
      {
        rule: "boros/kernel-folder",
        where: "packages/kernel/src/shared",
        problem:
          "It has 10 source files, and the limit is 9: file-1.ts, file-2.ts, file-3.ts, file-4.ts, file-5.ts, file-6.ts, file-7.ts, file-8.ts, file-9.ts, file-10.ts.",
        fix: `Move the files of another subject into the folder of that subject. ${NEW_FOLDER}`,
      },
    ]);
  });
});

describe("a test of the kernel", () => {
  it.each([
    ["beside its source", "plan/risk.test.ts", "plan"],
    ["beside its source in a deeper folder", "plan/ladder/rung.test.ts", "plan"],
    ["in a folder whose name only ends in tests", "plan/old-tests/risk.test.ts", "plan"],
    ["in a folder whose name only starts with tests", "plan/tests-old/risk.test.ts", "plan"],
    ["in a testing that is not the one of the package", "plan/testing/walk.test.ts", "plan"],
  ])("is refused %s, with the folder to move it to", (_, name, folder) => {
    expect(findingsOfKernel({ [name]: "" })).toEqual([
      {
        rule: "boros/kernel-folder",
        where: `packages/kernel/src/${name}`,
        problem: "It is a test, and it is outside tests, scenarios and testing.",
        fix: `Move it to packages/kernel/src/${folder}/tests, or to scenarios when it tests several subjects together.`,
      },
    ]);
  });

  it.each([
    ["a folder inside tests", "plan/tests/deep/risk.test.ts", "plan", "tests/deep"],
    ["a second tests inside tests", "plan/tests/tests/risk.test.ts", "plan", "tests/tests"],
    ["a folder inside scenarios", "scenarios/deep/stream.test.ts", "scenarios", "deep"],
  ])("is refused in %s, since tests is the only folder inside a folder", (_, name, folder, inner) => {
    expect(findingsOfKernel({ [name]: "" })).toEqual([
      {
        rule: "boros/kernel-folder",
        where: `packages/kernel/src/${name}`,
        problem: `It is in ${inner} inside ${folder}, and the only folder inside a folder is tests.`,
        fix: `Move a source file up into ${folder}, and a test or its data into scenarios or into the tests of its subject. ${NEW_FOLDER}`,
      },
    ]);
  });
});

describe("a folder of tests of the kernel", () => {
  it("holds only tests and the data that a test beside them reads, so a source file in it is refused", () => {
    const refused = {
      rule: "boros/kernel-folder",
      problem: "It is among tests, and it is neither a test nor data that a test beside it names.",
      fix: "Move code that helps tests to testing, any other code to the folder of its subject, and data beside the test that reads it. Delete data that no test reads.",
    };

    expect(
      findingsOfKernel({
        "plan/tests/risk.test.ts": 'import "./risk.ts";\nimport "./read.json";\n',
        "plan/tests/risk.ts": 'readFileSync("unread.json");\n',
        "plan/tests/read.json": "{}",
        "plan/tests/unread.json": "{}",
        "scenarios/state.ts": "",
        "policy/tests/policy.test.ts": 'import "../../plan/tests/unread.json";\n',
      }),
    ).toEqual([
      { ...refused, where: "packages/kernel/src/plan/tests/risk.ts" },
      { ...refused, where: "packages/kernel/src/plan/tests/unread.json" },
      { ...refused, where: "packages/kernel/src/scenarios/state.ts" },
    ]);
  });
});

describe("what the rule of the folders of the kernel leaves alone", () => {
  it("is testing, where a test may be beside what it tests and any file in any folder", () => {
    expect(
      findingsOfKernel({
        ...emptyFilesIn("testing", 21),
        "testing/walk.ts": importEach(["../index.ts"]) + importFromEachFolder("../"),
        "testing/walk.test.ts": "",
        "testing/deep/walk.test.ts": "",
        "testing/tests/walk.ts": "",
        "testing/tests/notes.md": "",
      }),
    ).toEqual([]);
  });
});

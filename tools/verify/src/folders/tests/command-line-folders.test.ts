import { describe, expect, it } from "vitest";
import type { Finding } from "../../finding.ts";
import { isSourcePath } from "../../repository-files.ts";
import { importsOfSourceFile } from "../../shared/imports.ts";
import { withTypeScriptParser } from "../../typescript-parser.ts";
import { applicationFolderFindings } from "../application-folders.ts";
import { commandLineFolderFindings } from "../command-line-folders.ts";

const FOLDERS_WITH_THEIR_ROW = [
  { folder: "commands", row: 1 },
  { folder: "doctor", row: 2 },
  { folder: "reports", row: 3 },
  { folder: "service", row: 3 },
  { folder: "updates", row: 4 },
  { folder: "backups", row: 5 },
  { folder: "history", row: 5 },
  { folder: "installation", row: 6 },
  { folder: "shared", row: 6 },
];

const NEW_FOLDER =
  "A subject that has no folder gets one, with a place in the order at the top of tools/verify/src/folders/command-line-folders.ts and a line in the map of docs/architecture.md.";

type TextOfEachPath = Record<string, string>;

function findingsOfPaths(
  textOfEachPath: TextOfEachPath,
  folderFindings: typeof commandLineFolderFindings = commandLineFolderFindings,
): Finding[] {
  return withTypeScriptParser((parseSourceFile) => {
    const files = Object.entries(textOfEachPath)
      .filter(([path]) => isSourcePath(path))
      .map(([path, text]) => parseSourceFile(path, text));
    return folderFindings(Object.keys(textOfEachPath), files, files.flatMap(importsOfSourceFile));
  });
}

function findingsOfCommandLine(textOfEachFile: TextOfEachPath): Finding[] {
  return findingsOfPaths(
    Object.fromEntries(
      Object.entries(textOfEachFile).map(([name, text]) => [`packages/cli/src/${name}`, text]),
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

describe("the folders of the command line", () => {
  it("are let through when each file is in a folder of the list, imports downwards and has its tests in place", () => {
    const sources = FOLDERS_WITH_THEIR_ROW.map(({ folder, row }) => [
      `${folder}/${folder}.ts`,
      importEach([
        "node:path",
        "@boros/application",
        "./beside.ts",
        "../constants.ts",
        ...FOLDERS_WITH_THEIR_ROW.filter((other) => other.row > row).map(
          (other) => `../${other.folder}/${other.folder}.ts`,
        ),
      ]),
    ]);

    expect(
      findingsOfCommandLine({
        ...Object.fromEntries(sources),
        "main.ts": importFromEachFolder("./"),
        "runner-main.ts": importFromEachFolder("./"),
        "constants.ts": "",
        "history/tests/history.test.ts": importFromEachFolder("../../"),
        "history/tests/lines.txt": "",
        "history/tests/lines.test.ts": 'readFileSync("lines.txt");\n',
        "scenarios/main.test.ts": importEach(["../main.ts"]) + importFromEachFolder("../"),
        "testing/programs.ts": importEach(["../main.ts"]) + importFromEachFolder("../"),
        "testing/programs.test.ts": "",
      }),
    ).toEqual([]);
  });

  it("are refused when there is no file to read, since the check would have read nothing", () => {
    expect(
      findingsOfPaths({ "packages/application/src/index.ts": "", "packages/cli/package.json": "" }),
    ).toEqual([
      {
        rule: "boros/check-matched-nothing",
        where: "packages/cli/src/**",
        problem:
          "The check boros/command-line-folder found no file to read, so it would pass having read nothing.",
        fix: "Run the rules from the root of the repository, or correct which files the check reads in tools/verify.",
      },
    ]);
  });

  it("are not those of the application, so a folder of one package is not taken for a folder of the other", () => {
    const paths = {
      "packages/application/src/service/front.ts": "",
      "packages/application/src/gates/gate.ts": "",
      "packages/application/src/history/history.ts": "",
      "packages/cli/src/service/serve.ts": "",
      "packages/cli/src/gates/gate.ts": "",
      "packages/cli/src/history/history.ts": "",
    };

    expect(findingsOfPaths(paths)).toEqual([
      {
        rule: "boros/command-line-folder",
        where: "packages/cli/src/gates/gate.ts",
        problem: "It is in gates, which is not in the list of the folders of the command line.",
        fix: `Move it into the folder of its subject. ${NEW_FOLDER}`,
      },
    ]);
    expect(
      findingsOfPaths(paths, applicationFolderFindings).map(({ rule, where, problem }) => [
        rule,
        where,
        problem,
      ]),
    ).toEqual([
      [
        "boros/application-folder",
        "packages/application/src/history/history.ts",
        "It is in history, which is not in the list of the folders of the application.",
      ],
    ]);
  });

  it("are counted apart from the folders of the same name in the application", () => {
    const filesOfBoth = Object.fromEntries(
      Object.keys(emptyFilesIn("service", 20)).flatMap((name) => [
        [`packages/cli/src/${name}`, ""],
        [`packages/application/src/${name}`, ""],
      ]),
    );

    expect(findingsOfPaths(filesOfBoth)).toEqual([]);
    expect(findingsOfPaths(filesOfBoth, applicationFolderFindings)).toEqual([]);
  });
});

describe("a file of the command line that is out of the listed folders", () => {
  it("is refused when it is loose and not one of the three that may be, a test too", () => {
    const refused = {
      rule: "boros/command-line-folder",
      problem: "It is loose in packages/cli/src/, where only main.ts, runner-main.ts, constants.ts may be.",
      fix: `Move it into the folder of its subject, and a test into the folder tests inside that one. ${NEW_FOLDER}`,
    };

    expect(
      findingsOfCommandLine({
        "main.ts": "",
        "runner-main.ts": "",
        "constants.ts": "",
        "index.ts": "",
        "main.test.ts": "",
      }),
    ).toEqual([
      { ...refused, where: "packages/cli/src/index.ts" },
      { ...refused, where: "packages/cli/src/main.test.ts" },
    ]);
  });

  it("is refused in a folder that is not in the list, whatever the file is", () => {
    const refused = {
      rule: "boros/command-line-folder",
      problem: "It is in tokens, which is not in the list of the folders of the command line.",
      fix: `Move it into the folder of its subject. ${NEW_FOLDER}`,
    };

    expect(findingsOfCommandLine({ "tokens/token.ts": "", "tokens/tests/token.test.ts": "" })).toEqual([
      { ...refused, where: "packages/cli/src/tokens/token.ts" },
      { ...refused, where: "packages/cli/src/tokens/tests/token.test.ts" },
    ]);
  });
});

describe("the order of the folders of the command line", () => {
  it.each([
    ["an import upwards", "history", "../service/serve.ts", "service"],
    ["an import between two folders of a row", "reports", "../service/serve.ts", "service"],
    ["an import of main.ts", "commands", "../main.ts", "main.ts"],
    ["an import of runner-main.ts", "commands", "../runner-main.ts", "runner-main.ts"],
  ])("refuses %s, at its line", (_, folder, specifier, imported) => {
    expect(
      findingsOfCommandLine({ [`${folder}/one.ts`]: importEach(["../constants.ts", specifier]) }),
    ).toEqual([
      {
        rule: "boros/command-line-folder",
        where: `packages/cli/src/${folder}/one.ts:2`,
        problem: `It imports ${specifier}, and ${imported} is not below ${folder} in the order of the folders, which docs/architecture.md shows.`,
        fix: `Import only from ${folder}, from constants.ts and from the folders below. Move the code that both files need into a folder below the two, or move this file into a folder above the one it imports.`,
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
        findingsOfCommandLine({ [`${folder}/one.ts`]: importFromEachFolder("../") }).map(
          ({ where }) => where,
        ),
      ).toEqual(linesRefused.map((line) => `packages/cli/src/${folder}/one.ts:${line}`));
    },
  );

  it("refuses an import of ports.ts, which any folder may import in the application alone", () => {
    const findings = findingsOfCommandLine({ "commands/one.ts": importEach(["../ports.ts"]) });

    expect(findings.map(({ where }) => where)).toEqual(["packages/cli/src/commands/one.ts:1"]);
  });
});

describe("the size of a folder of the command line", () => {
  it("is refused past 20 source files, tests left out", () => {
    const tests = { "history/tests/history.test.ts": "" };

    expect(findingsOfCommandLine({ ...emptyFilesIn("history", 20), ...tests })).toEqual([]);
    expect(findingsOfCommandLine({ ...emptyFilesIn("history", 21), ...tests })).toEqual([
      {
        rule: "boros/command-line-folder",
        where: "packages/cli/src/history",
        problem:
          "It has 21 source files, and the limit is 20: file-1.ts, file-2.ts, file-3.ts, file-4.ts, file-5.ts, file-6.ts, file-7.ts, file-8.ts, file-9.ts, file-10.ts, file-11.ts, file-12.ts, file-13.ts, file-14.ts, file-15.ts, file-16.ts, file-17.ts, file-18.ts, file-19.ts, file-20.ts, file-21.ts.",
        fix: `Move the files of another subject into the folder of that subject. ${NEW_FOLDER}`,
      },
    ]);
  });

  it("is refused in shared past 5 source files", () => {
    expect(findingsOfCommandLine(emptyFilesIn("shared", 5))).toEqual([]);
    expect(findingsOfCommandLine(emptyFilesIn("shared", 6))).toEqual([
      {
        rule: "boros/command-line-folder",
        where: "packages/cli/src/shared",
        problem:
          "It has 6 source files, and the limit is 5: file-1.ts, file-2.ts, file-3.ts, file-4.ts, file-5.ts, file-6.ts.",
        fix: `Move the files of another subject into the folder of that subject. ${NEW_FOLDER}`,
      },
    ]);
  });
});

describe("the place of a test of the command line", () => {
  it("is refused outside tests, scenarios and testing", () => {
    expect(findingsOfCommandLine({ "doctor/doctor-disk.test.ts": "" })).toEqual([
      {
        rule: "boros/command-line-folder",
        where: "packages/cli/src/doctor/doctor-disk.test.ts",
        problem: "It is a test, and it is outside tests, scenarios and testing.",
        fix: "Move it to packages/cli/src/doctor/tests, or to scenarios when it tests several subjects together.",
      },
    ]);
  });

  it("holds only tests and the data they name", () => {
    const refused = {
      rule: "boros/command-line-folder",
      problem: "It is among tests, and it is neither a test nor data that a test beside it names.",
      fix: "Move code that helps tests to testing, any other code to the folder of its subject, and data beside the test that reads it. Delete data that no test reads.",
    };

    expect(
      findingsOfCommandLine({
        "scenarios/night.test.ts": importEach(["./read.json"]),
        "scenarios/read.json": "{}",
        "scenarios/bench.ts": "",
        "doctor/tests/unread.json": "{}",
      }),
    ).toEqual([
      { ...refused, where: "packages/cli/src/scenarios/bench.ts" },
      { ...refused, where: "packages/cli/src/doctor/tests/unread.json" },
    ]);
  });

  it("is the only folder inside a folder", () => {
    expect(findingsOfCommandLine({ "service/launchd/plist.ts": "" })).toEqual([
      {
        rule: "boros/command-line-folder",
        where: "packages/cli/src/service/launchd/plist.ts",
        problem: "It is in launchd inside service, and the only folder inside a folder is tests.",
        fix: `Move a source file up into service, and a test or its data into scenarios or into the tests of its subject. ${NEW_FOLDER}`,
      },
    ]);
  });
});

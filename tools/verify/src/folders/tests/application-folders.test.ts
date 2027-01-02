import { describe, expect, it } from "vitest";
import { isSourcePath } from "../../repository-files.ts";
import { importsOfSourceFile } from "../../shared/imports.ts";
import { withTypeScriptParser } from "../../typescript-parser.ts";
import { applicationFolderFindings } from "../application-folders.ts";

const ROWS_FROM_THE_TOP = [
  ["weekly"],
  ["improve", "issues"],
  ["service"],
  ["notifications", "recovery", "rounds"],
  ["planning", "queue", "reports", "review", "runs"],
  ["readings"],
  ["gates"],
  ["sending"],
  ["briefs", "installation", "merge", "requests"],
  ["agent"],
  ["orders"],
  ["log", "project", "shared"],
];
const PLACED_FOLDERS = ROWS_FROM_THE_TOP.flatMap((row, height) => row.map((folder) => ({ folder, height })));

const NEW_FOLDER =
  "A subject that has no folder gets one, with a place in the order at the top of tools/verify/src/folders/application-folders.ts and a line in the map of docs/architecture.md.";

type Tree = Record<string, string>;

function findingsOfRepository(textOfEachPath: Tree) {
  return withTypeScriptParser((parseSourceFile) => {
    const files = Object.entries(textOfEachPath)
      .filter(([path]) => isSourcePath(path))
      .map(([path, text]) => parseSourceFile(path, text));
    return applicationFolderFindings(Object.keys(textOfEachPath), files, files.flatMap(importsOfSourceFile));
  });
}

function findingsOfTree(textOfEachFile: Tree) {
  const texts = Object.entries(textOfEachFile);
  const inFolder = texts.map(([name, text]) => [`packages/application/src/${name}`, text]);
  return findingsOfRepository(Object.fromEntries(inFolder));
}

const placesFoundIn = (textOfEachFile: Tree) => findingsOfTree(textOfEachFile).map(({ where }) => where);

const importing = (...specifiers: string[]) =>
  specifiers.map((specifier) => `import "${specifier}";\n`).join("");

const manyFiles = (folder: string, count: number): Tree =>
  Object.fromEntries(Array.from({ length: count }, (_, index) => [`${folder}/file-${index}.ts`, ""]));

const everyFolderImporting = importing(...PLACED_FOLDERS.map(({ folder }) => `../${folder}/${folder}.ts`));
const everyFolderImportingFromInside = everyFolderImporting.replaceAll("../", "../../");

describe("the folders of the application", () => {
  it("are let through when each file is in a folder of the list, imports downwards and has its tests in place", () => {
    const sources = PLACED_FOLDERS.map(({ folder, height }) => [
      `${folder}/${folder}.ts`,
      importing(
        "zod",
        "@boros/kernel",
        "./beside.ts",
        "../ports.ts",
        ...PLACED_FOLDERS.filter((other) => other.height > height).map(
          (other) => `../${other.folder}/${other.folder}.ts`,
        ),
      ),
    ]);

    expect(
      findingsOfTree({
        ...Object.fromEntries(sources),
        "index.ts": everyFolderImporting.replaceAll("../", "./"),
        "ports.ts": everyFolderImporting.replaceAll("../", "./"),
        "platform.d.ts": "",
        "gates/tests/gates.test.ts": everyFolderImportingFromInside,
        "scenarios/night.test.ts": everyFolderImporting,
        "scenarios/night.txt.test.ts": 'readFileSync("night.txt");\n',
        "scenarios/night.txt": "",
        "project/tests/project.golden.json": "{}",
        "project/tests/project.golden.test.ts": 'import golden from "./project.golden.json";\n',
      }),
    ).toEqual([]);
  });

  it("are not read outside the source of the application", () => {
    const findings = findingsOfRepository({
      "packages/application/src/index.ts": "",
      "packages/application/package.json": "{}",
      "packages/cli/src/loose.ts": importing("./service/service.ts"),
      "packages/cli/src/gates/deep/gate.test.ts": importing("../../planning/plan.ts"),
      "vendor/packages/application/src/log/log.ts": importing("../service/service.ts"),
    });
    expect(findings).toEqual([]);
  });

  it("are refused when there is no file to read, since the check would have read nothing", () => {
    expect(findingsOfRepository({ "packages/cli/src/loose.ts": "" })).toEqual([
      {
        rule: "boros/check-matched-nothing",
        where: "packages/application/src/**",
        problem:
          "The check boros/application-folder found no file to read, so it would pass having read nothing.",
        fix: "Run the rules from the root of the repository, or correct which files the check reads in tools/verify.",
      },
    ]);
  });
});

describe("a loose file", () => {
  it("is refused when it is not one of the three that may be loose, a test too", () => {
    const refused = {
      rule: "boros/application-folder",
      problem:
        "It is loose in packages/application/src/, where only index.ts, ports.ts, platform.d.ts may be.",
      fix: `Move it into the folder of its subject, and a test into the folder tests inside that one. ${NEW_FOLDER}`,
    };

    expect(
      findingsOfTree({
        "index.ts": "",
        "ports.ts": "",
        "platform.d.ts": "",
        "gate.ts": importing("./service/service.ts"),
        "index.test.ts": "",
      }),
    ).toEqual([
      { ...refused, where: "packages/application/src/gate.ts" },
      { ...refused, where: "packages/application/src/index.test.ts" },
    ]);
  });
});

describe("a folder that is not in the list", () => {
  it("is refused at each file it holds, whatever the file is", () => {
    const refused = {
      rule: "boros/application-folder",
      problem: "It is in pricing, which is not in the list of the folders of the application.",
      fix: `Move it into the folder of its subject. ${NEW_FOLDER}`,
    };

    expect(
      findingsOfTree({ "pricing/price.ts": importing("../log/log.ts"), "pricing/tests/price.test.ts": "" }),
    ).toEqual([
      { ...refused, where: "packages/application/src/pricing/price.ts" },
      { ...refused, where: "packages/application/src/pricing/tests/price.test.ts" },
    ]);
  });
});

describe("the order of the folders", () => {
  it("refuses an import upwards, at its line", () => {
    expect(findingsOfTree({ "gates/gate.ts": importing("../log/log.ts", "../planning/plan.ts") })).toEqual([
      {
        rule: "boros/application-folder",
        where: "packages/application/src/gates/gate.ts:2",
        problem:
          "It imports ../planning/plan.ts, and planning is not below gates in the order of the folders, which docs/architecture.md shows.",
        fix: "Import only from gates, from ports.ts and from the folders below. Move the code that both files need into a folder below the two, or move this file into a folder above the one it imports.",
      },
    ]);
  });

  it("refuses an import between two folders of one row", () => {
    expect(findingsOfTree({ "log/log.ts": importing("../project/project.ts") })).toEqual([
      {
        rule: "boros/application-folder",
        where: "packages/application/src/log/log.ts:1",
        problem:
          "It imports ../project/project.ts, and project is not below log in the order of the folders, which docs/architecture.md shows.",
        fix: "Import only from log, from ports.ts and from the folders below. Move the code that both files need into a folder below the two, or move this file into a folder above the one it imports.",
      },
    ]);
  });

  it("refuses a type taken upwards with import(), as it does any other import", () => {
    const text = 'export type Wake = import("../service/run.ts").Wake;\n';

    expect(placesFoundIn({ "log/log.ts": text })).toEqual(["packages/application/src/log/log.ts:1"]);
  });

  it.each(PLACED_FOLDERS)("refuses in $folder each folder that is not below it", ({ folder, height }) => {
    const notBelow = PLACED_FOLDERS.map((other, index) => ({ ...other, line: index + 1 })).filter(
      (other) => other.height <= height && other.folder !== folder,
    );

    expect(placesFoundIn({ [`${folder}/one.ts`]: everyFolderImporting })).toEqual(
      notBelow.map(({ line }) => `packages/application/src/${folder}/one.ts:${line}`),
    );
  });

  it.each(["../index.ts", "../scenarios/night.ts", "../testing/world.ts", "../pricing/price.ts"])(
    "refuses in the topmost folder an import of %s, which has no place in the order",
    (specifier) => {
      expect(placesFoundIn({ "weekly/week.ts": importing(specifier) })).toEqual([
        "packages/application/src/weekly/week.ts:1",
      ]);
    },
  );

  it("says nothing of an import that leaves the source of the application, which other rules hold", () => {
    const specifiers = ["../../package.json", "../../../kernel/src/index.ts"];

    expect(placesFoundIn({ "gates/gate.ts": importing(...specifiers) })).toEqual([]);
  });
});

describe("the size of a folder", () => {
  it.each(["improve", "gates", "log"])("is refused in %s past 20 source files, tests left out", (folder) => {
    const tests = { [`${folder}/tests/file.test.ts`]: "", [`${folder}/notes.md`]: "" };

    expect(findingsOfTree({ ...manyFiles(folder, 20), ...tests })).toEqual([]);
    expect(findingsOfTree({ ...manyFiles(folder, 21), ...tests })).toEqual([
      {
        rule: "boros/application-folder",
        where: `packages/application/src/${folder}`,
        problem:
          "It has 21 source files, and the limit is 20: file-0.ts, file-1.ts, file-2.ts, file-3.ts, file-4.ts, file-5.ts, file-6.ts, file-7.ts, file-8.ts, file-9.ts, file-10.ts, file-11.ts, file-12.ts, file-13.ts, file-14.ts, file-15.ts, file-16.ts, file-17.ts, file-18.ts, file-19.ts, file-20.ts.",
        fix: `Move the files of another subject into the folder of that subject. ${NEW_FOLDER}`,
      },
    ]);
  });

  it("is refused in shared past 5 source files", () => {
    expect(findingsOfTree(manyFiles("shared", 5))).toEqual([]);
    expect(findingsOfTree(manyFiles("shared", 6))).toEqual([
      {
        rule: "boros/application-folder",
        where: "packages/application/src/shared",
        problem:
          "It has 6 source files, and the limit is 5: file-0.ts, file-1.ts, file-2.ts, file-3.ts, file-4.ts, file-5.ts.",
        fix: `Move the files of another subject into the folder of that subject. ${NEW_FOLDER}`,
      },
    ]);
  });
});

describe("the place of a test", () => {
  it.each(["gates/gate.test.ts", "gates/deep/gate.test.ts"])(
    "is refused outside tests, scenarios and testing: %s",
    (name) => {
      expect(findingsOfTree({ [name]: importing("../service/service.ts") })).toEqual([
        {
          rule: "boros/application-folder",
          where: `packages/application/src/${name}`,
          problem: "It is a test, and it is outside tests, scenarios and testing.",
          fix: "Move it to packages/application/src/gates/tests, or to scenarios when it tests several subjects together.",
        },
      ]);
    },
  );

  it.each(["gates/tests", "scenarios"])("holds only tests and the data they name: %s", (folder) => {
    const refused = {
      rule: "boros/application-folder",
      problem: "It is among tests, and it is neither a test nor data that a test beside it names.",
      fix: "Move code that helps tests to testing, any other code to the folder of its subject, and data beside the test that reads it. Delete data that no test reads.",
    };

    expect(
      findingsOfTree({
        [`${folder}/gate.test.ts`]: importing("./world.ts", "./read.json"),
        [`${folder}/world.ts`]: `readFileSync("unread.json");\n${everyFolderImportingFromInside}`,
        [`${folder}/read.json`]: "{}",
        [`${folder}/unread.json`]: "{}",
        "merge/tests/merge.test.ts": importing("../../gates/tests/unread.json"),
      }),
    ).toEqual([
      { ...refused, where: `packages/application/src/${folder}/world.ts` },
      { ...refused, where: `packages/application/src/${folder}/unread.json` },
    ]);
  });

  it.each([
    ["gates/deep/gate.ts", "gates", "deep"],
    ["gates/tests/deep/gate.test.ts", "gates", "tests/deep"],
    ["gates/deep/tests/gate.json", "gates", "deep/tests"],
    ["scenarios/deep/night.test.ts", "scenarios", "deep"],
  ])("is the only folder inside a folder, so %s is refused", (name, folder, inner) => {
    expect(findingsOfTree({ [name]: "" })).toEqual([
      {
        rule: "boros/application-folder",
        where: `packages/application/src/${name}`,
        problem: `It is in ${inner} inside ${folder}, and the only folder inside a folder is tests.`,
        fix: `Move a source file up into ${folder}, and a test or its data into scenarios or into the tests of its subject. ${NEW_FOLDER}`,
      },
    ]);
  });

  it("is not looked at in testing, nor anything else there", () => {
    expect(
      findingsOfTree({
        ...manyFiles("testing", 21),
        "testing/world.ts": importing("../index.ts", "../scenarios/night.ts") + everyFolderImporting,
        "testing/world.test.ts": "",
        "testing/deep/world.ts": everyFolderImportingFromInside,
        "testing/tests/notes.md": "",
      }),
    ).toEqual([]);
  });
});

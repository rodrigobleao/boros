import { posix } from "node:path";
import type { Finding } from "../finding.ts";
import { isSourcePath } from "../repository-files.ts";
import type { TextOfFile } from "./doc-paths.ts";
import type { ImportOfFile } from "./imports.ts";
import { checkMatchedNothingFindings } from "./matched-nothing.ts";

const ROWS_OF_FOLDERS_FROM_THE_TOP: readonly (readonly string[])[] = [
  ["improve"],
  ["service"],
  ["recovery"],
  ["planning", "queue", "reports", "review", "runs"],
  ["gates"],
  ["briefs", "installation", "merge", "requests"],
  ["agent"],
  ["log", "project", "shared"],
];
const FOLDER_OF_SCENARIOS = "scenarios";
const FOLDER_OF_TEST_SUPPORT = "testing";
const FOLDERS_THAT_MAY_BE_THERE = new Set([
  ...ROWS_OF_FOLDERS_FROM_THE_TOP.flat(),
  FOLDER_OF_SCENARIOS,
  FOLDER_OF_TEST_SUPPORT,
]);

const FILE_OF_THE_PORTS = "ports.ts";
const FILES_THAT_MAY_BE_LOOSE = ["index.ts", FILE_OF_THE_PORTS, "platform.d.ts"];

const FOLDER_FOR_WHAT_HAS_NO_SUBJECT = "shared";
const MAX_SOURCE_FILES_IN_SHARED = 5;
const MAX_SOURCE_FILES_IN_A_FOLDER = 20;

const SOURCE_OF_THE_APPLICATION = "packages/application/src/";
const INNER_FOLDER_OF_TESTS = "tests";
const ENDING_OF_A_TEST = ".test.ts";

const WAY_TO_ADD_A_FOLDER =
  "A subject that has no folder gets one, with a place in the order at the top of tools/verify/src/checks/application-folders.ts and a line in the map of docs/architecture.md.";

type PlacedFile = Readonly<{
  path: string;
  name: string;
  folder: string | undefined;
  innerFolders: readonly string[];
}>;

function findingOfTheFolders(where: string, problem: string, fix: string): Finding {
  return { rule: "boros/application-folder", where, problem, fix };
}

function readPlaceOfFile(path: string): PlacedFile {
  const [folder, ...innerFolders] = path.slice(SOURCE_OF_THE_APPLICATION.length).split("/").slice(0, -1);
  return { path, name: posix.basename(path), folder, innerFolders };
}

function isTestOfTheApplication(path: string): boolean {
  return path.endsWith(ENDING_OF_A_TEST);
}

function isWhereTestsLive(file: PlacedFile): boolean {
  return file.folder === FOLDER_OF_SCENARIOS || file.innerFolders[0] === INNER_FOLDER_OF_TESTS;
}

function rowOfFolder(folder: string | undefined): number {
  return ROWS_OF_FOLDERS_FROM_THE_TOP.findIndex((row) => row.some((name) => name === folder));
}

function isSourceHeldToTheOrder(file: PlacedFile): boolean {
  return (
    rowOfFolder(file.folder) >= 0 &&
    isSourcePath(file.path) &&
    !isTestOfTheApplication(file.path) &&
    !isWhereTestsLive(file)
  );
}

function isDataOfTestBeside(file: PlacedFile, filesOfCode: readonly TextOfFile[]): boolean {
  return (
    !isSourcePath(file.path) &&
    filesOfCode.some(
      ({ path, text }) =>
        isTestOfTheApplication(path) &&
        posix.dirname(path) === posix.dirname(file.path) &&
        text.includes(file.name),
    )
  );
}

function looseFileFindings(file: PlacedFile): Finding[] {
  if (FILES_THAT_MAY_BE_LOOSE.includes(file.name)) return [];
  return [
    findingOfTheFolders(
      file.path,
      `It is loose in ${SOURCE_OF_THE_APPLICATION}, where only ${FILES_THAT_MAY_BE_LOOSE.join(", ")} may be.`,
      `Move it into the folder of its subject, and a test into the folder ${INNER_FOLDER_OF_TESTS} inside that one. ${WAY_TO_ADD_A_FOLDER}`,
    ),
  ];
}

function placeInFolderFindings(
  file: PlacedFile,
  folder: string,
  filesOfCode: readonly TextOfFile[],
): Finding[] {
  const isTest = isTestOfTheApplication(file.path);
  if (isTest && !isWhereTestsLive(file)) {
    return [
      findingOfTheFolders(
        file.path,
        `It is a test, and it is outside ${INNER_FOLDER_OF_TESTS}, ${FOLDER_OF_SCENARIOS} and ${FOLDER_OF_TEST_SUPPORT}.`,
        `Move it to ${SOURCE_OF_THE_APPLICATION}${folder}/${INNER_FOLDER_OF_TESTS}, or to ${FOLDER_OF_SCENARIOS} when it tests several subjects together.`,
      ),
    ];
  }
  const innerPath = file.innerFolders.join("/");
  if (!["", INNER_FOLDER_OF_TESTS].includes(innerPath)) {
    return [
      findingOfTheFolders(
        file.path,
        `It is in ${innerPath} inside ${folder}, and the only folder inside a folder is ${INNER_FOLDER_OF_TESTS}.`,
        `Move a source file up into ${folder}, and a test or its data into ${FOLDER_OF_SCENARIOS} or into the ${INNER_FOLDER_OF_TESTS} of its subject. ${WAY_TO_ADD_A_FOLDER}`,
      ),
    ];
  }
  if (isTest || !isWhereTestsLive(file) || isDataOfTestBeside(file, filesOfCode)) return [];
  return [
    findingOfTheFolders(
      file.path,
      "It is among tests, and it is neither a test nor data that a test beside it names.",
      `Move code that helps tests to ${FOLDER_OF_TEST_SUPPORT}, any other code to the folder of its subject, and data beside the test that reads it. Delete data that no test reads.`,
    ),
  ];
}

function placeFindings(file: PlacedFile, filesOfCode: readonly TextOfFile[]): Finding[] {
  if (file.folder === undefined) return looseFileFindings(file);
  if (FOLDERS_THAT_MAY_BE_THERE.has(file.folder)) {
    return file.folder === FOLDER_OF_TEST_SUPPORT
      ? []
      : placeInFolderFindings(file, file.folder, filesOfCode);
  }
  return [
    findingOfTheFolders(
      file.path,
      `It is in ${file.folder}, which is not in the list of the folders of the application.`,
      `Move it into the folder of its subject. ${WAY_TO_ADD_A_FOLDER}`,
    ),
  ];
}

function folderSizeFindings(sources: readonly PlacedFile[]): Finding[] {
  return ROWS_OF_FOLDERS_FROM_THE_TOP.flat().flatMap((folder) => {
    const names = sources.filter((source) => source.folder === folder).map((source) => source.name);
    const limit =
      folder === FOLDER_FOR_WHAT_HAS_NO_SUBJECT ? MAX_SOURCE_FILES_IN_SHARED : MAX_SOURCE_FILES_IN_A_FOLDER;
    if (names.length <= limit) return [];
    return [
      findingOfTheFolders(
        `${SOURCE_OF_THE_APPLICATION}${folder}`,
        `It has ${names.length} source files, and the limit is ${limit}: ${names.join(", ")}.`,
        `Move the files of another subject into the folder of that subject. ${WAY_TO_ADD_A_FOLDER}`,
      ),
    ];
  });
}

function importOrderFindings(file: PlacedFile, { line, specifier }: ImportOfFile): Finding[] {
  const importedPath = posix.join(posix.dirname(file.path), specifier);
  if (!importedPath.startsWith(SOURCE_OF_THE_APPLICATION)) return [];
  const [imported = ""] = importedPath.slice(SOURCE_OF_THE_APPLICATION.length).split("/");
  const isLetThrough =
    imported === file.folder ||
    imported === FILE_OF_THE_PORTS ||
    rowOfFolder(imported) > rowOfFolder(file.folder);
  if (isLetThrough) return [];
  return [
    findingOfTheFolders(
      `${file.path}:${line}`,
      `It imports ${specifier}, and ${imported} is not below ${file.folder} in the order of the folders, which docs/architecture.md shows.`,
      `Import only from ${file.folder}, from ${FILE_OF_THE_PORTS} and from the folders below. Move the code that both files need into a folder below the two, or move this file into a folder above the one it imports.`,
    ),
  ];
}

export function applicationFolderFindings(
  repositoryPaths: readonly string[],
  filesOfCode: readonly TextOfFile[],
  imports: readonly ImportOfFile[],
): Finding[] {
  const paths = repositoryPaths.filter((path) => path.startsWith(SOURCE_OF_THE_APPLICATION));
  const files = paths.map(readPlaceOfFile);
  const sources = files.filter(isSourceHeldToTheOrder);
  return [
    ...checkMatchedNothingFindings("boros/application-folder", `${SOURCE_OF_THE_APPLICATION}**`, paths),
    ...files.flatMap((file) => placeFindings(file, filesOfCode)),
    ...folderSizeFindings(sources),
    ...sources.flatMap((source) =>
      imports
        .filter((anImport) => anImport.path === source.path)
        .flatMap((anImport) => importOrderFindings(source, anImport)),
    ),
  ];
}

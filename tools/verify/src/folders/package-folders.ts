import { posix } from "node:path";
import type { Finding } from "../finding.ts";
import { isSourcePath } from "../repository-files.ts";
import type { TextOfFile } from "../shared/doc-paths.ts";
import type { ImportOfFile } from "../shared/imports.ts";
import { checkMatchedNothingFindings } from "../shared/matched-nothing.ts";

export type PackageInFolders = Readonly<{
  rule: string;
  name: string;
  source: string;
  rowsOfFoldersFromTheTop: readonly (readonly string[])[];
  filesThatMayBeLoose: readonly string[];
  looseFilesThatAnyFolderMayImport: readonly string[];
  maxSourceFilesInShared: number;
  looseFilesHaveTests?: true;
  pathOfThisList: string;
}>;

export type PackageWithTestsInFolders = Pick<PackageInFolders, "rule" | "source">;

const FOLDER_OF_SCENARIOS = "scenarios";
const FOLDER_OF_TEST_SUPPORT = "testing";
const INNER_FOLDER_OF_TESTS = "tests";
const ENDING_OF_A_TEST = ".test.ts";

const FOLDER_FOR_WHAT_HAS_NO_SUBJECT = "shared";
const MAX_SOURCE_FILES_IN_A_FOLDER = 20;

type PlacedFile = Readonly<{
  home: PackageInFolders;
  path: string;
  name: string;
  folder: string | undefined;
  innerFolders: readonly string[];
}>;

function describeWayToAddFolder(home: PackageInFolders): string {
  return `A subject that has no folder gets one, with a place in the order at the top of ${home.pathOfThisList} and a line in the map of docs/architecture.md.`;
}

function describeFolderOfLooseFileTests(home: PackageInFolders): string {
  if (!home.looseFilesHaveTests) return "";
  return `The test of a file that may be loose goes into ${home.source}${INNER_FOLDER_OF_TESTS}. `;
}

function readPlaceOfFile(home: PackageInFolders, path: string): PlacedFile {
  const [folder, ...innerFolders] = path.slice(home.source.length).split("/").slice(0, -1);
  return { home, path, name: posix.basename(path), folder, innerFolders };
}

function isPathOfTest(path: string): boolean {
  return path.endsWith(ENDING_OF_A_TEST);
}

function isWhereTestsLive(file: PlacedFile): boolean {
  return file.folder === FOLDER_OF_SCENARIOS || file.innerFolders[0] === INNER_FOLDER_OF_TESTS;
}

function rowOfFolder(home: PackageInFolders, folder: string | undefined): number {
  return home.rowsOfFoldersFromTheTop.findIndex((row) => row.some((name) => name === folder));
}

function isSourceHeldToTheOrder(file: PlacedFile): boolean {
  return (
    rowOfFolder(file.home, file.folder) >= 0 &&
    isSourcePath(file.path) &&
    !isPathOfTest(file.path) &&
    !isWhereTestsLive(file)
  );
}

function isDataOfTestBeside(pathOfData: string, filesOfCode: readonly TextOfFile[]): boolean {
  return (
    !isSourcePath(pathOfData) &&
    filesOfCode.some(
      ({ path, text }) =>
        isPathOfTest(path) &&
        posix.dirname(path) === posix.dirname(pathOfData) &&
        text.includes(posix.basename(pathOfData)),
    )
  );
}

function fileAmongTestsFindings(rule: string, path: string, filesOfCode: readonly TextOfFile[]): Finding[] {
  if (isPathOfTest(path) || isDataOfTestBeside(path, filesOfCode)) return [];
  return [
    {
      rule,
      where: path,
      problem: "It is among tests, and it is neither a test nor data that a test beside it names.",
      fix: `Move code that helps tests to ${FOLDER_OF_TEST_SUPPORT}, any other code to the folder of its subject, and data beside the test that reads it. Delete data that no test reads.`,
    },
  ];
}

function looseFileFindings({ home, path, name }: PlacedFile): Finding[] {
  if (home.filesThatMayBeLoose.includes(name)) return [];
  return [
    {
      rule: home.rule,
      where: path,
      problem: `It is loose in ${home.source}, where only ${home.filesThatMayBeLoose.join(", ")} may be.`,
      fix: `Move it into the folder of its subject, and a test into the folder ${INNER_FOLDER_OF_TESTS} inside that one. ${describeFolderOfLooseFileTests(home)}${describeWayToAddFolder(home)}`,
    },
  ];
}

function placeInFolderFindings(
  file: PlacedFile,
  folder: string,
  filesOfCode: readonly TextOfFile[],
): Finding[] {
  const { rule, source } = file.home;
  if (isPathOfTest(file.path) && !isWhereTestsLive(file)) {
    return [
      {
        rule,
        where: file.path,
        problem: `It is a test, and it is outside ${INNER_FOLDER_OF_TESTS}, ${FOLDER_OF_SCENARIOS} and ${FOLDER_OF_TEST_SUPPORT}.`,
        fix: `Move it to ${source}${folder}/${INNER_FOLDER_OF_TESTS}, or to ${FOLDER_OF_SCENARIOS} when it tests several subjects together.`,
      },
    ];
  }
  const innerPath = file.innerFolders.join("/");
  if (!["", INNER_FOLDER_OF_TESTS].includes(innerPath)) {
    return [
      {
        rule,
        where: file.path,
        problem: `It is in ${innerPath} inside ${folder}, and the only folder inside a folder is ${INNER_FOLDER_OF_TESTS}.`,
        fix: `Move a source file up into ${folder}, and a test or its data into ${FOLDER_OF_SCENARIOS} or into the ${INNER_FOLDER_OF_TESTS} of its subject. ${describeWayToAddFolder(file.home)}`,
      },
    ];
  }
  return isWhereTestsLive(file) ? fileAmongTestsFindings(rule, file.path, filesOfCode) : [];
}

function placeFindings(file: PlacedFile, filesOfCode: readonly TextOfFile[]): Finding[] {
  const { home, folder } = file;
  if (folder === undefined) return looseFileFindings(file);
  if (folder === FOLDER_OF_TEST_SUPPORT) return [];
  if (folder === INNER_FOLDER_OF_TESTS && home.looseFilesHaveTests) {
    return placeOfTestFindings(home.rule, file.path, filesOfCode);
  }
  if (folder === FOLDER_OF_SCENARIOS || rowOfFolder(home, folder) >= 0) {
    return placeInFolderFindings(file, folder, filesOfCode);
  }
  return [
    {
      rule: home.rule,
      where: file.path,
      problem: `It is in ${folder}, which is not in the list of the folders of ${home.name}.`,
      fix: `Move it into the folder of its subject. ${describeWayToAddFolder(home)}`,
    },
  ];
}

function folderSizeFindings(home: PackageInFolders, sources: readonly PlacedFile[]): Finding[] {
  return home.rowsOfFoldersFromTheTop.flat().flatMap((folder) => {
    const names = sources.filter((source) => source.folder === folder).map((source) => source.name);
    const limit =
      folder === FOLDER_FOR_WHAT_HAS_NO_SUBJECT ? home.maxSourceFilesInShared : MAX_SOURCE_FILES_IN_A_FOLDER;
    if (names.length <= limit) return [];
    return [
      {
        rule: home.rule,
        where: `${home.source}${folder}`,
        problem: `It has ${names.length} source files, and the limit is ${limit}: ${names.join(", ")}.`,
        fix: `Move the files of another subject into the folder of that subject. ${describeWayToAddFolder(home)}`,
      },
    ];
  });
}

function importOrderFindings(
  { home, path, folder }: PlacedFile,
  { line, specifier }: ImportOfFile,
): Finding[] {
  const importedPath = posix.join(posix.dirname(path), specifier);
  if (!importedPath.startsWith(home.source)) return [];
  const [imported = ""] = importedPath.slice(home.source.length).split("/");
  const letThroughByName = [folder, ...home.looseFilesThatAnyFolderMayImport];
  if (letThroughByName.includes(imported)) return [];
  if (rowOfFolder(home, imported) > rowOfFolder(home, folder)) return [];
  return [
    {
      rule: home.rule,
      where: `${path}:${line}`,
      problem: `It imports ${specifier}, and ${imported} is not below ${folder} in the order of the folders, which docs/architecture.md shows.`,
      fix: `Import only ${letThroughByName.map((name) => `from ${name}`).join(", ")} and from the folders below. Move the code that both files need into a folder below the two, or move this file into a folder above the one it imports.`,
    },
  ];
}

export function packageFolderFindings(
  home: PackageInFolders,
  repositoryPaths: readonly string[],
  filesOfCode: readonly TextOfFile[],
  imports: readonly ImportOfFile[],
): Finding[] {
  const paths = repositoryPaths.filter((path) => path.startsWith(home.source));
  const files = paths.map((path) => readPlaceOfFile(home, path));
  const sources = files.filter(isSourceHeldToTheOrder);
  return [
    ...checkMatchedNothingFindings(home.rule, `${home.source}**`, paths),
    ...files.flatMap((file) => placeFindings(file, filesOfCode)),
    ...folderSizeFindings(home, sources),
    ...sources.flatMap((source) =>
      imports
        .filter((anImport) => anImport.path === source.path)
        .flatMap((anImport) => importOrderFindings(source, anImport)),
    ),
  ];
}

function folderForTestsBesideSubject(path: string): string {
  const [folderOfSubject = ""] = `${posix.dirname(path)}/`.split(`/${INNER_FOLDER_OF_TESTS}/`);
  return posix.join(folderOfSubject, INNER_FOLDER_OF_TESTS);
}

function placeOfTestFindings(rule: string, path: string, filesOfCode: readonly TextOfFile[]): Finding[] {
  const folderForTests = folderForTestsBesideSubject(path);
  if (!isPathOfTest(path)) {
    return path.startsWith(`${folderForTests}/`) ? fileAmongTestsFindings(rule, path, filesOfCode) : [];
  }
  if (posix.dirname(path) === folderForTests) return [];
  return [
    {
      rule,
      where: path,
      problem: `It is a test, and it is neither in ${FOLDER_OF_TEST_SUPPORT} nor directly in the folder ${INNER_FOLDER_OF_TESTS} of what it tests.`,
      fix: `Move it to ${folderForTests}.`,
    },
  ];
}

export function testFolderFindings(
  { rule, source }: PackageWithTestsInFolders,
  repositoryPaths: readonly string[],
  filesOfCode: readonly TextOfFile[],
): Finding[] {
  const paths = repositoryPaths.filter((path) => path.startsWith(source));
  return [
    ...checkMatchedNothingFindings(rule, `${source}**`, paths),
    ...paths
      .filter((path) => !path.startsWith(`${source}${FOLDER_OF_TEST_SUPPORT}/`))
      .flatMap((path) => placeOfTestFindings(rule, path, filesOfCode)),
  ];
}

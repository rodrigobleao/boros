import { z } from "zod";
import type { Finding } from "../finding.ts";

export type TextOfFile = Readonly<{ path: string; text: string }>;

export const MARK_OF_A_PATH_NOT_MADE_YET = "(planned)";
export const MARK_OF_A_MADE_UP_PATH = "(example)";

const FOLDERS_OF_THE_REPOSITORY_THAT_A_DOCUMENT_NAMES = [
  "packages/",
  "tools/",
  "docs/",
  "lint-rules/",
  ".github/",
  ".claude/",
];

const NAME_IN_BACKTICKS = /`([^`\s]+)`( \((?:planned|example)\))?/g;
const START_OF_A_PATH_FROM_HERE = /^\.\//;
const ANCHOR_OR_LINE_AFTER_A_PATH = /(?:#|:\d).*$/;
const FIRST_SIGN_OF_A_PATTERN = /[*<{]/;
const FOLDER_SEPARATOR = "/";
const NOT_FOUND = -1;

const SCRIPT_IN_BACKTICKS = /`pnpm (?:run )?([a-z][\w:-]*)/g;
const COMMANDS_OF_PNPM_THAT_ARE_NOT_SCRIPTS = new Set(["exec", "install", "add", "dlx"]);
const TEST_FILE_IN_BACKTICKS = /`([^`\s]*\.test\.ts)`/g;

const RootPackageSchema = z.object({ scripts: z.record(z.string(), z.string()).optional() });

type NameOnLine = Readonly<{ name: string; line: number; isMarked: boolean }>;

function namesInBackticksOnEachLine(text: string, pattern: RegExp): NameOnLine[] {
  return text.split("\n").flatMap((lineText, index) =>
    [...lineText.matchAll(pattern)].map((match) => ({
      name: match[1] ?? "",
      line: index + 1,
      isMarked: match[2] !== undefined,
    })),
  );
}

function pathNamedInRepository(name: string): string | undefined {
  const path = name.replace(START_OF_A_PATH_FROM_HERE, "");
  const isOfTheRepository = FOLDERS_OF_THE_REPOSITORY_THAT_A_DOCUMENT_NAMES.some((folder) =>
    path.startsWith(folder),
  );
  return isOfTheRepository ? path.replace(ANCHOR_OR_LINE_AFTER_A_PATH, "") : undefined;
}

export function isNamedPathInRepository(namedPath: string, repositoryPaths: readonly string[]): boolean {
  const signOfPattern = namedPath.search(FIRST_SIGN_OF_A_PATTERN);
  if (signOfPattern === NOT_FOUND) {
    const folder = namedPath.endsWith(FOLDER_SEPARATOR) ? namedPath : `${namedPath}${FOLDER_SEPARATOR}`;
    return repositoryPaths.some((path) => path === namedPath || path.startsWith(folder));
  }
  const fixedStart = namedPath.slice(0, signOfPattern);
  return repositoryPaths.some((path) => path.startsWith(fixedStart));
}

export function pathMentionFindings(document: TextOfFile, repositoryPaths: readonly string[]): Finding[] {
  return namesInBackticksOnEachLine(document.text, NAME_IN_BACKTICKS).flatMap(({ name, line, isMarked }) => {
    const path = pathNamedInRepository(name);
    if (path === undefined || isMarked || isNamedPathInRepository(path, repositoryPaths)) return [];
    return [
      {
        rule: "boros/doc-path",
        where: `${document.path}:${line}`,
        problem: `It names ${path}, which is not in the repository.`,
        fix: `Write the path as it is now, or take the sentence out. Follow a path that planned work will make with ${MARK_OF_A_PATH_NOT_MADE_YET}, and a made-up one with ${MARK_OF_A_MADE_UP_PATH}, after the closing backtick.`,
      },
    ];
  });
}

export function scriptMentionFindings(guide: TextOfFile, rootPackageJson: string): Finding[] {
  const scripts = RootPackageSchema.parse(JSON.parse(rootPackageJson)).scripts ?? {};
  return namesInBackticksOnEachLine(guide.text, SCRIPT_IN_BACKTICKS)
    .filter(({ name }) => !COMMANDS_OF_PNPM_THAT_ARE_NOT_SCRIPTS.has(name) && !Object.hasOwn(scripts, name))
    .map(({ name, line }) => ({
      rule: "boros/doc-script",
      where: `${guide.path}:${line}`,
      problem: `It names the script ${name}, which the package.json of the root does not have.`,
      fix: "Name a script of the package.json of the root as it is now, or add the script there.",
    }));
}

export function testMentionFindings(threatModel: TextOfFile, repositoryPaths: readonly string[]): Finding[] {
  return namesInBackticksOnEachLine(threatModel.text, TEST_FILE_IN_BACKTICKS)
    .filter(
      ({ name }) =>
        !repositoryPaths.some((path) => path === name || path.endsWith(`${FOLDER_SEPARATOR}${name}`)),
    )
    .map(({ name, line }) => ({
      rule: "boros/doc-test",
      where: `${threatModel.path}:${line}`,
      problem: `It names the test ${name}, which no file of the repository is.`,
      fix: "Name the test file that proves the control as it is now, or say that the control has no proof yet.",
    }));
}

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { declarationsOfCodeNamed } from "@boros/mutation/proof/declarations.ts";
import { describeRow, FOLDER_OF_TABLES, type TableOfNames } from "@boros/mutation/proof/table.ts";
import { differencesOfTrees, type RenameAllowed } from "@boros/mutation/proof/trees.ts";
import { lineOfPosition } from "@boros/verify/checks/source-tokens.ts";
import { isSourcePath } from "@boros/verify/repository-files.ts";
import { type ParseSourceFile, withTypeScriptParser } from "@boros/verify/typescript-parser.ts";

const END_OF_FIELD_IN_GIT_LIST = "\0";
const STATUS_OF_FILE_CHANGED_IN_PLACE = "M";

type PathsChanged = Readonly<{ inPlace: readonly string[]; addedOrDeleted: readonly string[] }>;

function runGit(root: string, gitArguments: readonly string[]): string {
  return execFileSync("git", gitArguments, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: Number.POSITIVE_INFINITY,
  });
}

function pathsChangedSince(root: string, since: string): PathsChanged {
  const fields = runGit(root, ["diff", "--name-status", "--no-renames", "-z", since]).split(
    END_OF_FIELD_IN_GIT_LIST,
  );
  const changed = fields.flatMap((status, index) => {
    const path = fields[index + 1];
    return index % 2 === 0 && path !== undefined && status !== "" ? [{ status, path }] : [];
  });
  const untracked = runGit(root, ["ls-files", "-z", "--others", "--exclude-standard"])
    .split(END_OF_FIELD_IN_GIT_LIST)
    .filter((path) => path !== "");
  const pathsWhere = (isInPlace: boolean) =>
    changed
      .filter(({ status }) => (status === STATUS_OF_FILE_CHANGED_IN_PLACE) === isInPlace)
      .map(({ path }) => path);
  return { inPlace: pathsWhere(true), addedOrDeleted: [...pathsWhere(false), ...untracked] };
}

function textAtCommit(root: string, since: string, path: string): string {
  return runGit(root, ["show", `${since}:${path}`]);
}

function renamesAllowedByTable(
  root: string,
  since: string,
  table: TableOfNames,
  parseSourceFile: ParseSourceFile,
): Readonly<{ renames: RenameAllowed[]; unknownRows: string[] }> {
  const renames: RenameAllowed[] = [];
  const unknownRows: string[] = [];
  for (const row of table.rows) {
    const before = parseSourceFile(row.file, textAtCommit(root, since, row.file));
    const [declaration, ...others] = declarationsOfCodeNamed(before.syntaxTree, row.name, row.within);
    if (declaration === undefined || others.length > 0) {
      unknownRows.push(
        `${describeRow(row)}: the row names no one declaration of a name of code before the sweep`,
      );
    } else {
      renames.push({ name: row.name, to: row.to, kind: declaration.kind });
    }
  }
  return { renames, unknownRows };
}

function differencesOfPathChangedInPlace(
  root: string,
  since: string,
  path: string,
  compare: (path: string, before: string, after: string) => string[],
): string[] {
  if (!isSourcePath(path)) return [`${path}: a file that holds no code changed`];
  return compare(path, textAtCommit(root, since, path), readFileSync(join(root, path), "utf8"));
}

export function differencesBeyondTable(root: string, table: TableOfNames, since: string): string[] {
  return withTypeScriptParser((parseSourceFile) => {
    const { renames, unknownRows } = renamesAllowedByTable(root, since, table, parseSourceFile);
    const compareTreesOfPath = (path: string, before: string, after: string) => {
      const treeBefore = parseSourceFile(path, before);
      const describeNode = (node: { getStart: () => number }) =>
        `${path}:${lineOfPosition(before, node.getStart())}`;
      return differencesOfTrees(
        { renames, describeNode },
        treeBefore.syntaxTree,
        parseSourceFile(path, after).syntaxTree,
      );
    };
    const isOutsideTables = (path: string) => !path.startsWith(FOLDER_OF_TABLES);
    const { inPlace, addedOrDeleted } = pathsChangedSince(root, since);
    return [
      ...unknownRows,
      ...inPlace
        .filter(isOutsideTables)
        .flatMap((path) => differencesOfPathChangedInPlace(root, since, path, compareTreesOfPath)),
      ...addedOrDeleted.filter(isOutsideTables).map((path) => `${path}: a file was added or deleted`),
    ];
  });
}

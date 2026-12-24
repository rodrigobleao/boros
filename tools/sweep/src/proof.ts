import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { lineOfPosition } from "@boros/verify/checks/source-tokens.ts";
import { isSourcePath } from "@boros/verify/repository-files.ts";
import { type ParseSourceFile, withTypeScriptParser } from "@boros/verify/typescript-parser.ts";
import { declarationsOfCodeNamed, kindOfDeclarationNamed } from "./declarations.ts";
import { describeRow, type TableOfNames } from "./table.ts";
import { differencesOfTrees, type RenameAllowed } from "./trees.ts";

export const FOLDER_OF_TABLES = "tools/sweep/names/";

const END_OF_FIELD_IN_GIT_LIST = "\0";
const STATUS_OF_FILE_CHANGED_IN_PLACE = "M";

type ChangedPath = Readonly<{ status: string; path: string }>;

function runGit(root: string, gitArguments: readonly string[]): string {
  return execFileSync("git", gitArguments, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: Number.POSITIVE_INFINITY,
  });
}

function pathsChangedSince(root: string, since: string): ChangedPath[] {
  const fields = runGit(root, ["diff", "--name-status", "--no-renames", "-z", since]).split(
    END_OF_FIELD_IN_GIT_LIST,
  );
  const changed = fields.flatMap((status, index) => {
    const path = fields[index + 1];
    return index % 2 === 0 && path !== undefined && status !== "" ? [{ status, path }] : [];
  });
  const untracked = runGit(root, ["ls-files", "-z", "--others", "--exclude-standard"])
    .split(END_OF_FIELD_IN_GIT_LIST)
    .filter((path) => path !== "")
    .map((path) => ({ status: "A", path }));
  return [...changed, ...untracked];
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
    const kind = declaration === undefined ? undefined : kindOfDeclarationNamed(declaration);
    if (kind === undefined || kind === "field" || others.length > 0) {
      unknownRows.push(
        `${describeRow(row)}: the row names no one declaration of a name of code before the sweep`,
      );
    } else {
      renames.push({ name: row.name, to: row.to, kind });
    }
  }
  return { renames, unknownRows };
}

function differencesOfPath(
  root: string,
  since: string,
  changed: ChangedPath,
  compare: (path: string, before: string, after: string) => string[],
): string[] {
  if (changed.path.startsWith(FOLDER_OF_TABLES)) return [];
  if (changed.status !== STATUS_OF_FILE_CHANGED_IN_PLACE)
    return [`${changed.path}: a file was added or deleted`];
  if (!isSourcePath(changed.path)) return [`${changed.path}: a file that holds no code changed`];
  const before = textAtCommit(root, since, changed.path);
  return compare(changed.path, before, readFileSync(join(root, changed.path), "utf8"));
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
    const differences = pathsChangedSince(root, since).flatMap((changed) =>
      differencesOfPath(root, since, changed, compareTreesOfPath),
    );
    return [...unknownRows, ...differences];
  });
}

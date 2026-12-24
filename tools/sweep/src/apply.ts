import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TableOfNames } from "@boros/mutation/proof/table.ts";
import { listPathsGitDoesNotIgnore } from "@boros/verify/git-paths.ts";
import { isSourcePath } from "@boros/verify/repository-files.ts";
import { withTypeScriptParser } from "@boros/verify/typescript-parser.ts";
import { formatFilesWithBiome } from "./biome.ts";
import { textWithoutComments } from "./comments.ts";
import { renameNamesOfTable } from "./renames.ts";

export type OutcomeOfSweep =
  | Readonly<{ kind: "swept"; paths: readonly string[] }>
  | Readonly<{ kind: "refused"; reasons: readonly string[] }>;

export function sourcePathsUnderPrefixes(root: string, prefixes: readonly string[]): string[] {
  return listPathsGitDoesNotIgnore(root).filter(
    (path) => isSourcePath(path) && prefixes.some((prefix) => path.startsWith(prefix)),
  );
}

function takeCommentsOutOfFiles(root: string, paths: readonly string[]): string[] {
  return withTypeScriptParser((parseSourceFile) =>
    paths.filter((path) => {
      const text = readFileSync(join(root, path), "utf8");
      const textWithout = textWithoutComments(parseSourceFile(path, text));
      if (textWithout === text) return false;
      writeFileSync(join(root, path), textWithout);
      return true;
    }),
  );
}

export function sweepWithTableOfNames(root: string, table: TableOfNames): OutcomeOfSweep {
  const renames = renameNamesOfTable(root, table.rows);
  if (renames.kind !== "renamed") return renames;
  const uncommented = takeCommentsOutOfFiles(root, sourcePathsUnderPrefixes(root, table.prefixes));
  const paths = [...new Set([...renames.paths, ...uncommented])].sort();
  formatFilesWithBiome(root, paths);
  return { kind: "swept", paths };
}

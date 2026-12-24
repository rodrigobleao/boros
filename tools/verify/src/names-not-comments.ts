import { readFileSync } from "node:fs";
import { join } from "node:path";
import { commentFindings } from "./checks/comments.ts";
import { canFileDeclareTests } from "./checks/file-kinds.ts";
import { functionNameFindings, functionNameTakenFindings } from "./checks/function-names.ts";
import { BIOME_CONFIGURATION_PATH, functionSizeListFindings } from "./checks/function-size-list.ts";
import { anchorsOfMarkdownHeadings, MEASUREMENTS_PATH } from "./checks/measurement-anchors.ts";
import { isPathUnderSweptPrefix, PLANNED_SWEEP_ORDER, sweptListFindings } from "./checks/swept.ts";
import { titlesOfTestsThatRun } from "./checks/test-titles.ts";
import { whyLineFindings } from "./checks/why-lines.ts";
import type { Finding } from "./finding.ts";
import { withTypeScriptParser } from "./typescript-parser.ts";

export type RepositoryFiles = Readonly<{ root: string; paths: readonly string[] }>;

const SOURCE_FILE_ENDINGS = [".ts", ".mts", ".mjs", ".js"];

function isSourcePath(path: string): boolean {
  return SOURCE_FILE_ENDINGS.some((ending) => path.endsWith(ending));
}

function readTextOfRepositoryFile(repository: RepositoryFiles, path: string): string {
  return readFileSync(join(repository.root, path), "utf8");
}

function computeOnceWhenFirstRead<Computed>(compute: () => Computed): () => Computed {
  let held: { computed: Computed } | undefined;
  return () => {
    held ??= { computed: compute() };
    return held.computed;
  };
}

function findingsOfSweptCode(repository: RepositoryFiles, sweptPathPrefixes: readonly string[]): Finding[] {
  return withTypeScriptParser((parseSourceFile) => {
    const parseFileOfRepository = (path: string) =>
      parseSourceFile(path, readTextOfRepositoryFile(repository, path));
    const sourcePaths = repository.paths.filter(isSourcePath);
    const sweptFiles = sourcePaths
      .filter((path) => isPathUnderSweptPrefix(path, sweptPathPrefixes))
      .map(parseFileOfRepository);
    const readTitlesOfTestsThatRun = computeOnceWhenFirstRead(
      () =>
        new Set(
          sourcePaths
            .filter(canFileDeclareTests)
            .flatMap((path) => titlesOfTestsThatRun(parseFileOfRepository(path).syntaxTree)),
        ),
    );
    const readAnchorsOfMeasurements = computeOnceWhenFirstRead(() =>
      repository.paths.includes(MEASUREMENTS_PATH)
        ? anchorsOfMarkdownHeadings(readTextOfRepositoryFile(repository, MEASUREMENTS_PATH))
        : undefined,
    );
    return [
      ...sweptFiles.flatMap(commentFindings),
      ...sweptFiles.flatMap((file) =>
        whyLineFindings(file, readTitlesOfTestsThatRun, readAnchorsOfMeasurements),
      ),
      ...sweptFiles.flatMap(functionNameFindings),
      ...functionNameTakenFindings(sweptFiles),
    ];
  });
}

export function namesNotCommentsFindings(
  repository: RepositoryFiles,
  sweptPathPrefixes: readonly string[],
): Finding[] {
  return [
    ...sweptListFindings(sweptPathPrefixes, PLANNED_SWEEP_ORDER),
    ...functionSizeListFindings(
      readTextOfRepositoryFile(repository, BIOME_CONFIGURATION_PATH),
      sweptPathPrefixes,
    ),
    ...findingsOfSweptCode(repository, sweptPathPrefixes),
  ];
}

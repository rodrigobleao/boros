import { readFileSync } from "node:fs";
import { join } from "node:path";
import { functionBodyTakenFindings } from "@boros/verify/checks/function-bodies.ts";
import { functionNameFindings, functionNameTakenFindings } from "@boros/verify/checks/function-names.ts";
import type { Finding } from "@boros/verify/finding.ts";
import { withTypeScriptParser } from "@boros/verify/typescript-parser.ts";
import { sourcePathsUnderPrefixes } from "./apply.ts";
import { functionsOverTheLimitOfLines } from "./biome.ts";
import { commentsTakenOut } from "./comments.ts";

export type CountForSweep = Readonly<{
  files: number;
  comments: number;
  refusedNames: readonly Finding[];
  longFunctions: readonly string[];
}>;

export function countForSweep(root: string, prefixes: readonly string[]): CountForSweep {
  const paths = sourcePathsUnderPrefixes(root, prefixes);
  return withTypeScriptParser((parseSourceFile) => {
    const files = paths.map((path) => parseSourceFile(path, readFileSync(join(root, path), "utf8")));
    return {
      files: files.length,
      comments: files.reduce((count, file) => count + commentsTakenOut(file).length, 0),
      refusedNames: [
        ...files.flatMap(functionNameFindings),
        ...functionNameTakenFindings(files),
        ...functionBodyTakenFindings(files),
      ],
      longFunctions: functionsOverTheLimitOfLines(root, paths),
    };
  });
}

export function describeCountForSweep(count: CountForSweep): string {
  return [
    `Files: ${count.files}`,
    `Comments to take out: ${count.comments}`,
    `Names the check refuses: ${count.refusedNames.length}`,
    ...count.refusedNames.map((finding) => `  ${finding.where}  ${finding.rule}`),
    `Functions over the limit of lines: ${count.longFunctions.length}`,
    ...count.longFunctions.map((place) => `  ${place}`),
    "",
  ].join("\n");
}

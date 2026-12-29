import type { Finding } from "../../finding.ts";
import { isSourcePath } from "../../repository-files.ts";
import { withTypeScriptParser } from "../../typescript-parser.ts";
import { adapterFolderFindings } from "../adapter-folders.ts";
import { importsOfSourceFile } from "../imports.ts";

export const WAY_TO_ADD_A_FOLDER_OF_AN_ADAPTER =
  "A subject that has no folder gets one, with a place in the order at the top of tools/verify/src/checks/adapter-folders.ts and a line in the map of docs/architecture.md.";

export type TextOfEachName = Record<string, string>;

export const SMALLEST_TREE_OF_BOTH_ADAPTERS: TextOfEachName = {
  "packages/adapters/workspace-git/src/index.ts": "",
  "packages/adapters/issues-github/src/index.ts": "",
};

export function findingsOfTreeWithAdapters(textOfEachPath: TextOfEachName): Finding[] {
  return withTypeScriptParser((parseSourceFile) => {
    const sourceFiles = Object.keys(textOfEachPath)
      .filter(isSourcePath)
      .map((path) => parseSourceFile(path, textOfEachPath[path] ?? ""));
    return adapterFolderFindings(
      Object.keys(textOfEachPath),
      sourceFiles,
      sourceFiles.flatMap(importsOfSourceFile),
    );
  });
}

export function placeUnderSource(source: string, textOfEachName: TextOfEachName): TextOfEachName {
  return Object.fromEntries(Object.entries(textOfEachName).map(([name, text]) => [`${source}${name}`, text]));
}

export function writeImportsOf(specifiers: readonly string[]): string {
  return specifiers.map((specifier) => `import "${specifier}";\n`).join("");
}

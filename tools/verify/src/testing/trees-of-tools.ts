import type { Finding } from "../finding.ts";
import { toolFolderFindings } from "../folders/tool-folders.ts";
import { isSourcePath } from "../repository-files.ts";
import { importsOfSourceFile } from "../shared/imports.ts";
import { withTypeScriptParser } from "../typescript-parser.ts";
import { placeUnderSource, type TextOfEachName } from "./trees-of-adapters.ts";

export const SMALLEST_TREE_OF_THE_THREE_TOOLS: TextOfEachName = {
  "tools/mutation/src/cli.ts": "",
  "tools/verify/src/cli.ts": "",
  "tools/sweep/src/cli.ts": "",
};

export const REFUSED_AMONG_THE_TESTS_OF_A_TOOL = {
  rule: "boros/tool-folder",
  problem: "It is among tests, and it is neither a test nor data that a test beside it names.",
  fix: "Move code that helps tests to testing, any other code to the folder of its subject, and data beside the test that reads it. Delete data that no test reads.",
};

export function findingsOfTreeWithTools(textOfEachPath: TextOfEachName): Finding[] {
  return withTypeScriptParser((parseSourceFile) => {
    const files = Object.entries(textOfEachPath)
      .filter(([path]) => isSourcePath(path))
      .map(([path, text]) => parseSourceFile(path, text));
    return toolFolderFindings(Object.keys(textOfEachPath), files, files.flatMap(importsOfSourceFile));
  });
}

export function findingsOfTool(tool: string, textOfEachName: TextOfEachName): Finding[] {
  return findingsOfTreeWithTools({
    ...SMALLEST_TREE_OF_THE_THREE_TOOLS,
    ...placeUnderSource(`${tool}/src/`, textOfEachName),
  });
}

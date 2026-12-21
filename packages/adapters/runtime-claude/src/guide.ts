import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GUIDE_FILES, MAX_GUIDE_CHARS } from "./constants.ts";

function read(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

/**
 * How to work in a repository, as the repository says it in its guide for agents. Claude Code would
 * read the guide by itself only together with the settings of the folder, which a run must not
 * load. So boros reads the guide and hands it over as text, which can ask but cannot run anything.
 */
export function guideIn(workspace: string): string | undefined {
  for (const name of GUIDE_FILES) {
    const content = read(join(workspace, name))?.trim();
    if (content) {
      const cut =
        content.length > MAX_GUIDE_CHARS
          ? `\n\n[The rest of ${name} is not shown here. Read the file for it.]`
          : "";
      return `How to work in this repository, from its ${name}:\n\n${content.slice(0, MAX_GUIDE_CHARS)}${cut}`;
    }
  }
  return undefined;
}

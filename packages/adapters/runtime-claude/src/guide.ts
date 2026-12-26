import { readFileSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { GUIDE_FILES } from "@boros/application";
import { MAX_GUIDE_CHARS } from "./constants.ts";

/** Where a path leads once every link on it is followed, or nothing when it leads nowhere. */
function realPathOf(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

/**
 * The text of a file of the workspace, only when it is a regular file that lies where its name says:
 * a link, a file under a folder that is one, a folder, a device or a pipe is read as no file at all.
 */
function read(root: string, name: string): string | undefined {
  const place = join(root, name);
  try {
    const regular = realPathOf(place) === place && statSync(place).isFile();
    return regular ? readFileSync(place, "utf8") : undefined;
  } catch {
    return undefined;
  }
}

/**
 * How to work in a repository, as the repository says it in its guide for agents. Claude Code would
 * read the guide by itself only together with the settings of the folder, which a run must not
 * load. So boros reads the guide and hands it over as text, which can ask but cannot run anything.
 * It reads it outside the sandbox, so a guide that is a link, which could lead to any file of the
 * machine, counts as none.
 */
export function guideIn(workspace: string): string | undefined {
  const root = realPathOf(workspace);
  if (!root) return undefined;
  for (const name of GUIDE_FILES) {
    const content = read(root, name)?.trim();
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

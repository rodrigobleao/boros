import type { ProjectConfig } from "@boros/application";
import { gitOutput, trunkOf } from "../shared/git.ts";

const START_OF_COMMIT = "\u0001";
const END_OF_ENTRY = "\0";
const BEFORE_FIRST_PATH = `${END_OF_ENTRY}\n`;

export async function listPathsOfLastChanges(
  project: ProjectConfig,
  mostChanges: number,
): Promise<string[][]> {
  const printed = await gitOutput(project.repository, [
    "log",
    `--max-count=${mostChanges}`,
    "--first-parent",
    "--no-renames",
    "--name-only",
    "-z",
    "--format=%x01",
    trunkOf(project),
  ]);
  const commits = printed.split(START_OF_COMMIT).slice(1);
  return commits.map((commit) =>
    commit
      .slice(BEFORE_FIRST_PATH.length)
      .split(END_OF_ENTRY)
      .filter((path) => path !== ""),
  );
}

import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

export const PATCH_VARIABLE = "BOROS_PATCH";

export const TRUNK_AS_THE_FORGE_GAVE_IT = "origin/main";

const PATCH_WHATEVER_GIT_IS_SET_TO = [
  "-c",
  "core.quotepath=off",
  "diff",
  "--no-color",
  "--no-ext-diff",
  "--text",
];

export function patchOfChangeUnderReview(
  repositoryRoot: string,
  environment: Readonly<Record<string, string | undefined>>,
  folder: string,
): string | undefined {
  const named = environment[PATCH_VARIABLE];
  if (named !== undefined) return readFileSync(named, "utf8");
  const fork = spawnSync("git", ["merge-base", "HEAD", TRUNK_AS_THE_FORGE_GAVE_IT], {
    cwd: repositoryRoot,
    encoding: "utf8",
  });
  if (fork.status !== 0) return undefined;
  return execFileSync("git", [...PATCH_WHATEVER_GIT_IS_SET_TO, fork.stdout.trim(), "--", folder], {
    cwd: repositoryRoot,
    encoding: "utf8",
  });
}

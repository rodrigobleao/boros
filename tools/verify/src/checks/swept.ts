import type { Finding } from "../finding.ts";

export const SWEPT_LIST_PATH = "tools/verify/src/checks/swept.ts";

export const SWEPT_PATH_PREFIXES: readonly string[] = [];

export const PLANNED_SWEEP_ORDER: readonly string[] = [
  "tools/verify/",
  "lint-rules/",
  "vitest.config.ts",
  "packages/adapters/runtime-process/",
  "packages/adapters/runtime-scripted/",
  "packages/adapters/sandbox-srt/",
  "packages/adapters/notices-webhook/",
  "packages/adapters/gates-command/",
  "packages/adapters/container-docker/",
  "packages/adapters/code-map-builtin/",
  "packages/adapters/store-sqlite/",
  "packages/adapters/runtime-claude/",
  "packages/api/",
  "packages/adapters/issues-github/",
  "tools/mutation/",
  "packages/adapters/workspace-git/",
  "packages/cli/",
  "packages/jobs/",
  "packages/application/",
  "packages/kernel/",
];

export function isPathUnderSweptPrefix(path: string, sweptPathPrefixes: readonly string[]): boolean {
  return sweptPathPrefixes.some((prefix) => path.startsWith(prefix));
}

export function sweptListFindings(
  sweptPathPrefixes: readonly string[],
  plannedSweepOrder: readonly string[],
): Finding[] {
  return sweptPathPrefixes
    .filter((prefix) => !plannedSweepOrder.includes(prefix))
    .map((prefix) => ({
      rule: "boros/swept-list",
      where: SWEPT_LIST_PATH,
      problem: `The enrolled prefix ${prefix} is not in the planned order of the sweep, so it may hold no file.`,
      fix: "Enrol a prefix exactly as PLANNED_SWEEP_ORDER writes it, and add a new package to that order first.",
    }));
}

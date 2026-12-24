import type { Finding } from "../finding.ts";

export const SWEPT_LIST_PATH = "tools/verify/src/checks/swept.ts";

export type SweepOfPrefix = Readonly<{ prefix: string; swept: boolean }>;

export const SWEEP_OF_EACH_PLANNED_PREFIX: readonly SweepOfPrefix[] = [
  {
    prefix: "tools/sweep/",
    swept: false,
  },
  {
    prefix: "tools/verify/",
    swept: false,
  },
  {
    prefix: "lint-rules/",
    swept: false,
  },
  {
    prefix: "vitest.config.ts",
    swept: false,
  },
  {
    prefix: "packages/adapters/runtime-process/",
    swept: false,
  },
  {
    prefix: "packages/adapters/runtime-scripted/",
    swept: false,
  },
  {
    prefix: "packages/adapters/sandbox-srt/",
    swept: false,
  },
  {
    prefix: "packages/adapters/notices-webhook/",
    swept: false,
  },
  {
    prefix: "packages/adapters/gates-command/",
    swept: false,
  },
  {
    prefix: "packages/adapters/container-docker/",
    swept: false,
  },
  {
    prefix: "packages/adapters/code-map-builtin/",
    swept: false,
  },
  {
    prefix: "packages/adapters/store-sqlite/",
    swept: false,
  },
  {
    prefix: "packages/adapters/runtime-claude/",
    swept: false,
  },
  {
    prefix: "packages/api/",
    swept: false,
  },
  {
    prefix: "packages/adapters/issues-github/",
    swept: false,
  },
  {
    prefix: "tools/mutation/",
    swept: false,
  },
  {
    prefix: "packages/adapters/workspace-git/",
    swept: false,
  },
  {
    prefix: "packages/cli/",
    swept: false,
  },
  {
    prefix: "packages/jobs/",
    swept: false,
  },
  {
    prefix: "packages/application/",
    swept: false,
  },
  {
    prefix: "packages/kernel/",
    swept: false,
  },
];

function prefixesOfBlocks(blocks: readonly SweepOfPrefix[]): string[] {
  return blocks.map((block) => block.prefix);
}

function prefixesMarkedSwept(blocks: readonly SweepOfPrefix[]): string[] {
  return prefixesOfBlocks(blocks.filter((block) => block.swept));
}

export const PLANNED_SWEEP_ORDER: readonly string[] = prefixesOfBlocks(SWEEP_OF_EACH_PLANNED_PREFIX);

export const SWEPT_PATH_PREFIXES: readonly string[] = prefixesMarkedSwept(SWEEP_OF_EACH_PLANNED_PREFIX);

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
      fix: "Enrol a prefix by marking its block of SWEEP_OF_EACH_PLANNED_PREFIX swept: true, and give a new package a block of its own first.",
    }));
}

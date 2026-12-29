import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isPathUnderSweptPrefix, PLANNED_SWEEP_ORDER, sweptListFindings } from "../swept.ts";

const REPOSITORY_ROOT = join(import.meta.dirname, "..", "..", "..", "..", "..");
const FOLDERS_THAT_HOLD_PACKAGES = ["packages", "packages/adapters", "tools"];

function listPackageFoldersOfRepository(): string[] {
  return FOLDERS_THAT_HOLD_PACKAGES.flatMap((folder) =>
    readdirSync(join(REPOSITORY_ROOT, folder))
      .filter((name) => existsSync(join(REPOSITORY_ROOT, folder, name, "package.json")))
      .map((name) => `${folder}/${name}/`),
  );
}

describe("the planned order of the sweep", () => {
  it("goes from what nothing depends on to what everything depends on, the smallest first among equals", () => {
    expect(PLANNED_SWEEP_ORDER).toEqual([
      "tools/sweep/",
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
    ]);
  });

  it("holds every package of the repository, so that none is left out of the sweep", () => {
    const packagesLeftOut = listPackageFoldersOfRepository().filter(
      (folder) => !PLANNED_SWEEP_ORDER.includes(folder),
    );

    expect(packagesLeftOut).toEqual([]);
  });
});

describe("a path under a swept prefix", () => {
  it("is one that starts with an enrolled prefix", () => {
    const enrolled = ["tools/verify/", "lint-rules/"];
    const paths = [
      "tools/verify/src/cli.ts",
      "lint-rules/fixtures/kernel/purity.bad.ts",
      "tools/mutation/src/cli.ts",
    ];

    expect(paths.filter((path) => isPathUnderSweptPrefix(path, enrolled))).toEqual([
      "tools/verify/src/cli.ts",
      "lint-rules/fixtures/kernel/purity.bad.ts",
    ]);
  });

  it("is no path at all while nothing is enrolled", () => {
    expect(isPathUnderSweptPrefix("tools/verify/src/cli.ts", [])).toBe(false);
  });
});

describe("the list of what was swept", () => {
  it("may hold any prefix of the planned order", () => {
    expect(sweptListFindings(["lint-rules/", "tools/verify/"], ["tools/verify/", "lint-rules/"])).toEqual([]);
  });

  it("is refused with a prefix that the planned order does not write the same way", () => {
    expect(sweptListFindings(["tools/verify", "lint-rules/"], ["tools/verify/", "lint-rules/"])).toEqual([
      {
        rule: "boros/swept-list",
        where: "tools/verify/src/names/swept.ts",
        problem:
          "The enrolled prefix tools/verify is not in the planned order of the sweep, so it may hold no file.",
        fix: "Enrol a prefix by marking its block of SWEEP_OF_EACH_PLANNED_PREFIX swept: true, and give a new package a block of its own first.",
      },
    ]);
  });
});

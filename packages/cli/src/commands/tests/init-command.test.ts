import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gitOutput } from "@boros/workspace-git";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installTestProject, type TestInstallation } from "../../testing/installation.ts";

const TIMEOUT_MS = 60_000;
const BOROS = join(import.meta.dirname, "..", "..", "..", "bin", "boros.mjs");
const NODE_FLAGS = ["--disable-warning=ExperimentalWarning"];

let installed: TestInstallation;
beforeEach(async () => {
  installed = await installTestProject();
  // The remote is a local repository: init never reaches it.
  const remote = { url: installed.project.repository };
  const write = (name: string, project: object) =>
    writeFileSync(join(installed.folder, name), JSON.stringify(project));
  const { repository: _held, ...rest } = installed.project;
  write("project.json", { ...rest, repository: "made/shop.git", trunk: "develop", remote });
  write("second.json", { ...rest, id: "second", repository: "second.git", remote });
  write("alone.json", { ...rest, repository: "alone.git" });
});
afterEach(() => installed.remove());

function boros(...args: string[]) {
  return spawnSync(process.execPath, [...NODE_FLAGS, BOROS, ...args], {
    cwd: installed.folder,
    encoding: "utf8",
  });
}

describe("the init command", () => {
  it(
    "makes the repository, says where it is, and opens no database",
    async () => {
      const made = join(realpathSync(installed.folder), "made", "shop.git");
      const result = boros("init", "--project", "project.json", "--data", "data");

      expect(result.status).toBe(0);
      expect(result.stdout).toBe(`made the repository at ${made}\n`);
      expect(await gitOutput(made, ["symbolic-ref", "HEAD"])).toBe("refs/heads/develop");
      expect(existsSync(join(installed.folder, "data"))).toBe(false);

      const again = boros("init", "--project", "project.json", "--data", "data");
      expect(again.status).toBe(1);
      expect(again.stdout).toBe("");
      expect(again.stderr).toBe(`boros: ${made} is not empty; nothing was changed\n`);
    },
    TIMEOUT_MS,
  );

  it(
    "says that a project without a remote needs a repository with its trunk, and makes nothing",
    async () => {
      const result = boros("init", "--project", "alone.json", "--data", "data");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("names no remote needs a repository that already holds its trunk");
      expect(existsSync(join(installed.folder, "alone.git"))).toBe(false);
      expect(existsSync(join(installed.folder, "data"))).toBe(false);
    },
    TIMEOUT_MS,
  );

  it(
    "is a usage error without a project, and the usage text names it",
    async () => {
      mkdirSync(join(installed.folder, "data"));
      const result = boros("init");
      expect(result.status).toBe(2);
      expect(result.stderr).toContain("usage: boros <command>");
      expect(boros().stderr).toMatch(/^ {2}init /m);
    },
    TIMEOUT_MS,
  );

  it(
    "is a usage error with more than one project, and makes none of the repositories",
    async () => {
      const result = boros("init", "--project", "project.json", "--project", "second.json");
      expect(result.status).toBe(2);
      expect(result.stdout).toBe("");
      expect(existsSync(join(installed.folder, "made"))).toBe(false);
      expect(existsSync(join(installed.folder, "second.git"))).toBe(false);
    },
    TIMEOUT_MS,
  );
});

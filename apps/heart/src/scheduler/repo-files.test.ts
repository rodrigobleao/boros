import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { gitTrackedFiles, REPO_FILES_TTL_MS, RepoFiles } from "./repo-files";

describe("a checkout's tracked files for the scheduler (FIX-87)", () => {
  it("lists the files git tracks, not untracked ones", () => {
    const dir = tempDir("repo-files");
    const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
    git("init", "-q", "-b", "main");
    mkdirSync(join(dir, "db/migrations"), { recursive: true });
    writeFileSync(join(dir, "db/migrations/0001.sql"), "x\n");
    git("add", "-A");
    writeFileSync(join(dir, "loose.ts"), "x\n");
    expect(gitTrackedFiles(dir)).toEqual(["db/migrations/0001.sql"]);
  });

  it("reads a checkout again only after its time to live or a merge", () => {
    let now = new Date("2026-12-08T10:00:00Z");
    let reads = 0;
    const files = new RepoFiles(
      () => now,
      () => {},
      () => {
        reads++;
        return ["a.ts"];
      },
    );
    files.files("/repo");
    files.files("/repo");
    expect(reads).toBe(1);
    now = new Date(now.getTime() + REPO_FILES_TTL_MS);
    files.files("/repo");
    expect(reads).toBe(2);
    files.invalidate();
    files.files("/repo");
    expect(reads).toBe(3);
  });

  it("gives null and says why when a checkout cannot be listed", () => {
    const warnings: string[] = [];
    const files = new RepoFiles(
      undefined,
      (m) => warnings.push(m),
      () => {
        throw new Error("not a git repository");
      },
    );
    expect(files.files("/gone")).toBeNull();
    expect(warnings[0]).toContain("Cannot list the files of /gone");
    expect(warnings[0]).toContain("not a git repository");
  });
});

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { listMessagesOfCommitsOfHead } from "../git-commits.ts";

const folders: string[] = [];
afterAll(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

function makeFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), "boros-verify-git-commits-"));
  folders.push(folder);
  return folder;
}

function runGit(folder: string, ...gitArguments: string[]): string {
  return execFileSync(
    "git",
    ["-c", "user.name=boros", "-c", "user.email=boros@example.com", ...gitArguments],
    {
      cwd: folder,
      encoding: "utf8",
    },
  ).trim();
}

describe("the messages of the commits of HEAD", () => {
  it("are each commit that HEAD reaches, newest first, with its whole message", () => {
    const folder = makeFolder();
    runGit(folder, "init", "--quiet");
    writeFileSync(join(folder, "a.txt"), "a\n");
    runGit(folder, "add", "a.txt");
    runGit(folder, "commit", "--quiet", "-m", "feat: the first");
    runGit(
      folder,
      "commit",
      "--quiet",
      "--allow-empty",
      "-m",
      "fix: the second",
      "-m",
      "Why it was made.\n\nRefs #1",
    );

    expect(listMessagesOfCommitsOfHead(folder)).toEqual([
      {
        id: runGit(folder, "rev-parse", "HEAD"),
        message: "fix: the second\n\nWhy it was made.\n\nRefs #1\n",
      },
      { id: runGit(folder, "rev-parse", "HEAD~1"), message: "feat: the first\n" },
    ]);
  });

  it("are none in a repository that has no commit yet", () => {
    const folder = makeFolder();
    runGit(folder, "init", "--quiet");

    expect(listMessagesOfCommitsOfHead(folder)).toEqual([]);
  });

  it("cannot be read in a folder that is not a repository, and the failure says so", () => {
    const folder = makeFolder();

    expect(() => listMessagesOfCommitsOfHead(folder)).toThrow(
      `git could not read the commit of HEAD in ${folder}: fatal: not a git repository`,
    );
  });
});

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { listPathsGitDoesNotIgnore } from "./git-paths.ts";

const repositoryRoot = mkdtempSync(join(tmpdir(), "boros-verify-git-paths-"));
afterAll(() => rmSync(repositoryRoot, { recursive: true, force: true }));

function writeFileOfRepository(path: string, text: string): void {
  mkdirSync(join(repositoryRoot, path, ".."), { recursive: true });
  writeFileSync(join(repositoryRoot, path), text);
}

function runGitInRepository(...gitArguments: string[]): void {
  execFileSync("git", gitArguments, { cwd: repositoryRoot });
}

describe("the paths that git does not ignore", () => {
  it("are the tracked files and the new ones, without the ignored ones and the ones that are gone", () => {
    runGitInRepository("init", "--quiet");
    writeFileOfRepository(".gitignore", "built/\n");
    writeFileOfRepository("source/tracked.ts", "export const tracked = 1;\n");
    writeFileOfRepository("source/gone.ts", "export const gone = 1;\n");
    writeFileOfRepository("built/ignored.js", "export const ignored = 1;\n");
    runGitInRepository("add", ".gitignore", "source/tracked.ts", "source/gone.ts");
    rmSync(join(repositoryRoot, "source/gone.ts"));
    writeFileOfRepository("source/new file.ts", "export const fresh = 1;\n");

    expect(listPathsGitDoesNotIgnore(repositoryRoot).sort()).toEqual([
      ".gitignore",
      "source/new file.ts",
      "source/tracked.ts",
    ]);
  });
});

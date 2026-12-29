import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { PATCH_VARIABLE, patchOfChangeUnderReview } from "../change-under-review.ts";

const KEPT = "kept";
const NO_VARIABLE = {};

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function runGitIn(repositoryRoot: string, ...gitArguments: string[]): void {
  execFileSync("git", gitArguments, { cwd: repositoryRoot });
}

function writeFileOf(repositoryRoot: string, path: string, text: string): void {
  mkdirSync(join(repositoryRoot, path, ".."), { recursive: true });
  writeFileSync(join(repositoryRoot, path), text);
}

function commitAll(repositoryRoot: string, message: string): void {
  runGitIn(repositoryRoot, "add", "--all");
  runGitIn(
    repositoryRoot,
    "-c",
    "user.name=tester",
    "-c",
    "user.email=tester@example.test",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "--quiet",
    "--message",
    message,
  );
}

function repositoryWithTrunk(textOfEachPath: Record<string, string>): string {
  const repositoryRoot = mkdtempSync(join(tmpdir(), "boros-verify-change-"));
  roots.push(repositoryRoot);
  runGitIn(repositoryRoot, "init", "--quiet");
  for (const [path, text] of Object.entries(textOfEachPath)) writeFileOf(repositoryRoot, path, text);
  commitAll(repositoryRoot, "the trunk");
  runGitIn(repositoryRoot, "update-ref", "refs/remotes/origin/main", "HEAD");
  return repositoryRoot;
}

describe("the patch of the change under review", () => {
  it("is the file that boros names for the gates of a stream, whatever git says", () => {
    const repositoryRoot = repositoryWithTrunk({ "kept/a.json": "{}\n" });
    const patchFile = join(repositoryRoot, "..", `${repositoryRoot.split("/").at(-1)}.patch`);
    roots.push(patchFile);
    writeFileSync(patchFile, "the patch of the stream\n");

    expect(patchOfChangeUnderReview(repositoryRoot, { [PATCH_VARIABLE]: patchFile }, KEPT)).toBe(
      "the patch of the stream\n",
    );
  });

  it("is what the folder holds now against where it left the trunk, in its commits and out of them", () => {
    const repositoryRoot = repositoryWithTrunk({
      "kept/a.json": "{}\n",
      "kept/b.json": "{}\n",
      "src/c.ts": "1\n",
    });
    writeFileOf(repositoryRoot, "kept/a.json", '{ "a": 1 }\n');
    commitAll(repositoryRoot, "a step");
    rmSync(join(repositoryRoot, "kept/b.json"));
    writeFileOf(repositoryRoot, "src/c.ts", "2\n");

    const patch = patchOfChangeUnderReview(repositoryRoot, NO_VARIABLE, KEPT) ?? "";

    expect(patch).toContain("--- a/kept/a.json\n");
    expect(patch).toContain("deleted file mode");
    expect(patch).toContain("--- a/kept/b.json\n");
    expect(patch).not.toContain("src/c.ts");
  });

  it("is the patch of a folder that the change took away whole", () => {
    const repositoryRoot = repositoryWithTrunk({ "kept/a.json": "{}\n", "src/c.ts": "1\n" });
    rmSync(join(repositoryRoot, KEPT), { recursive: true });

    const patch = patchOfChangeUnderReview(repositoryRoot, NO_VARIABLE, KEPT) ?? "";

    expect(patch).toContain("--- a/kept/a.json\n+++ /dev/null\n");
  });

  it("is nothing when there is no trunk to compare with", () => {
    const repositoryRoot = repositoryWithTrunk({ "kept/a.json": "{}\n" });
    runGitIn(repositoryRoot, "update-ref", "-d", "refs/remotes/origin/main");
    writeFileOf(repositoryRoot, "kept/a.json", '{ "a": 1 }\n');

    expect(patchOfChangeUnderReview(repositoryRoot, NO_VARIABLE, KEPT)).toBeUndefined();
  });

  it("names every file as it is and as text, in no colour and by no program of the person", () => {
    const named = "kept/événement.json";
    const repositoryRoot = repositoryWithTrunk({ [named]: "{}\n", "kept/zero.json": "{\0}\n" });
    runGitIn(repositoryRoot, "config", "color.diff", "always");
    runGitIn(repositoryRoot, "config", "diff.external", "false");
    writeFileOf(repositoryRoot, named, '{ "a": 1 }\n');
    writeFileOf(repositoryRoot, "kept/zero.json", "{\0 }\n");

    const patch = patchOfChangeUnderReview(repositoryRoot, NO_VARIABLE, KEPT) ?? "";

    expect(patch).toContain(`--- a/${named}\n`);
    expect(patch).toContain("--- a/kept/zero.json\n");
    expect(patch).not.toContain("\u001b[");
  });
});

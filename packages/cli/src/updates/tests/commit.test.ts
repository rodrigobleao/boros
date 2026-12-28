import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { commitOf } from "../commit.ts";

const folder = mkdtempSync(join(tmpdir(), "boros-commit-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

/** Runs git in a folder, as someone who is nobody on this machine. */
function git(cwd: string, ...args: string[]): string {
  const identity = [
    "-c",
    "user.name=boros",
    "-c",
    "user.email=boros@example.invalid",
    "-c",
    "commit.gpgsign=false",
  ];
  return execFileSync("git", [...identity, ...args], { cwd, encoding: "utf8" }).trim();
}

describe("the commit that boros runs", () => {
  it("is the one its folder is at, also asked from a folder inside it", () => {
    const checkout = mkdtempSync(join(folder, "checkout-"));
    git(checkout, "init", "--quiet");
    writeFileSync(join(checkout, "file.txt"), "one\n");
    git(checkout, "add", ".");
    git(checkout, "commit", "--quiet", "-m", "one");
    const head = git(checkout, "rev-parse", "HEAD");

    expect(head).toMatch(/^[0-9a-f]{40}$/);
    expect(commitOf(checkout)).toBe(head);
    // A file that changed and was not committed is not told: the commit is still the one checked out.
    writeFileSync(join(checkout, "file.txt"), "two\n");
    expect(commitOf(checkout)).toBe(head);
  });

  it("is not known in a folder that is no checkout, or one that has no commit yet", () => {
    expect(commitOf(mkdtempSync(join(folder, "plain-")))).toBeUndefined();
    const empty = mkdtempSync(join(folder, "empty-"));
    git(empty, "init", "--quiet");
    expect(commitOf(empty)).toBeUndefined();
  });

  it("is not known when git is not there, or answers something that is no commit", () => {
    const checkout = mkdtempSync(join(folder, "checkout-"));
    expect(commitOf(checkout, join(folder, "no-such-git"))).toBeUndefined();
    // A program that succeeds and prints its arguments answers no commit.
    expect(commitOf(checkout, "echo")).toBeUndefined();
  });

  it("is asked of the folder of this copy of boros when no other is given", () => {
    // A program in the place of git, which keeps what it was asked and answers a commit.
    const program = join(folder, "git-that-tells");
    const commit = "0123456789abcdef0123456789abcdef01234567";
    writeFileSync(program, `#!/bin/sh\nprintf '%s\\n' "$@" > "$0.asked"\necho ${commit}\n`, { mode: 0o755 });

    expect(commitOf(undefined, program)).toBe(commit);
    const asked = readFileSync(`${program}.asked`, "utf8").trim().split("\n");
    const folderOfTheCodeThatAsks = dirname(import.meta.dirname);
    expect(asked).toEqual(["-C", `${folderOfTheCodeThatAsks}/`, "rev-parse", "HEAD"]);
  });
});

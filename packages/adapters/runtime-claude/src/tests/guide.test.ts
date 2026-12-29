import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { guideIn } from "../guide.ts";

const AGENTS_GUIDE =
  "How to work in this repository, from its AGENTS.md:\n\nRun pnpm verify before you finish.";
const CLAUDE_GUIDE = "How to work in this repository, from its CLAUDE.md:\n\nKeep each file short.";

const made: string[] = [];
afterEach(() => {
  for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** A new folder, as `tmpdir` names it: on macOS that name goes through a link of the system. */
function folder(): string {
  const path = mkdtempSync(join(tmpdir(), "boros-guide-"));
  made.push(path);
  return path;
}

function withClaudeGuide(workspace: string): string {
  writeFileSync(join(workspace, "CLAUDE.md"), "Keep each file short.\n");
  return workspace;
}

describe("the guide of a workspace", () => {
  it("is read from a regular file, also when the path of the workspace goes through a link", () => {
    const workspace = folder();
    writeFileSync(join(workspace, "AGENTS.md"), "Run pnpm verify before you finish.\n");
    expect(guideIn(workspace)).toBe(AGENTS_GUIDE);

    const alias = join(folder(), "alias");
    symlinkSync(workspace, alias);
    expect(guideIn(alias)).toBe(AGENTS_GUIDE);
  });

  it("is not read through a link to a file outside the workspace, and the next name is tried", () => {
    const secret = join(folder(), "secret.txt");
    writeFileSync(secret, "A file that the sandbox does not let a run read.\n");

    const alone = folder();
    symlinkSync(secret, join(alone, "AGENTS.md"));
    expect(guideIn(alone)).toBeUndefined();

    const beside = withClaudeGuide(folder());
    symlinkSync(secret, join(beside, "AGENTS.md"));
    expect(guideIn(beside)).toBe(CLAUDE_GUIDE);
  });

  it("is not read through a link to another file of the workspace either", () => {
    const alone = folder();
    writeFileSync(join(alone, "notes.md"), "Run pnpm verify before you finish.\n");
    symlinkSync(join(alone, "notes.md"), join(alone, "AGENTS.md"));
    expect(guideIn(alone)).toBeUndefined();

    const beside = withClaudeGuide(folder());
    writeFileSync(join(beside, "notes.md"), "Run pnpm verify before you finish.\n");
    symlinkSync(join(beside, "notes.md"), join(beside, "AGENTS.md"));
    expect(guideIn(beside)).toBe(CLAUDE_GUIDE);
  });

  it("is not a folder that bears its name, and the next name is tried", () => {
    const workspace = withClaudeGuide(folder());
    mkdirSync(join(workspace, "AGENTS.md"));
    writeFileSync(join(workspace, "AGENTS.md", "README.md"), "Run pnpm verify before you finish.\n");
    expect(guideIn(workspace)).toBe(CLAUDE_GUIDE);
  });

  it("is not a pipe that bears its name, which would hold the read until something writes to it", () => {
    const workspace = withClaudeGuide(folder());
    const pipe = join(workspace, "AGENTS.md");
    execFileSync("mkfifo", [pipe]);
    // A writer waits on the pipe, so that a pipe that were read gives its text here instead of
    // holding the test for ever. Since it is not read, the writer waits until it is ended.
    const writer = spawn("sh", ["-c", 'printf "Planted text." > "$0"', pipe], { stdio: "ignore" });
    try {
      expect(guideIn(workspace)).toBe(CLAUDE_GUIDE);
    } finally {
      writer.kill();
    }
  });

  it("is none when there is no file by any of its names, or no workspace at all", () => {
    const workspace = folder();
    expect(guideIn(workspace)).toBeUndefined();
    expect(guideIn(join(workspace, "gone"))).toBeUndefined();
  });
});

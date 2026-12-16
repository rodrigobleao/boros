import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execa } from "execa";
import { afterEach, beforeEach, expect, it } from "vitest";
import { commitHunks } from "./commits";

let dir: string;
let cwd: string;
const git = async (...args: string[]) => (await execa("git", args, { cwd })).stdout;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "sweep-test-"));
  cwd = dir;
  await git("init", "-q");
  await git("config", "user.email", "test@example.org");
  await git("config", "user.name", "Test");
  await writeFile(join(dir, "file"), "one\nkeep\nthree\n");
  await git("add", "file");
  await git("commit", "-qm", "base");
  await git("worktree", "add", "--detach", "linked");
  cwd = join(dir, "linked");
  await writeFile(join(cwd, "file"), "1\nextra\nkeep\n3\n");
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});
const edits = [
  { item: 8, outcome: "done" as const, hunks: [2] },
  { item: 9, outcome: "done" as const, hunks: [1] },
];
it("makes one commit per item in a linked worktree, even in reverse file order", async () => {
  const result = await commitHunks(cwd, edits, new Set([8, 9]), (p) => p === "file");
  expect(result.map((c) => c.subject)).toEqual(["fix: address sweep #9", "fix: address sweep #8"]);
  expect(await git("show", "HEAD~:file")).toBe("one\nkeep\n3");
  expect(await git("status", "--porcelain")).toBe("");
});
it("keeps HEAD and index intact for incomplete, duplicate, foreign or out-of-scope edits", async () => {
  const before = await git("rev-parse", "HEAD");
  const allowed = new Set([8, 9]);
  await expect(commitHunks(cwd, edits.slice(0, 1), allowed, () => true)).rejects.toThrow("Unassigned");
  await expect(
    commitHunks(
      cwd,
      edits.map((o) => ({ ...o, hunks: [1] })),
      allowed,
      () => true,
    ),
  ).rejects.toThrow("repeated");
  await expect(commitHunks(cwd, edits, new Set([8]), () => true)).rejects.toThrow("Unexpected");
  await expect(commitHunks(cwd, edits, allowed, () => false)).rejects.toThrow("scope");
  expect(await git("rev-parse", "HEAD")).toBe(before);
  expect(await git("diff", "--cached")).toBe("");
});

it("splits the edits of a retained blocked checkpoint without discarding it", async () => {
  await git("commit", "-am", "wip(APP-1): blocked");
  const tip = await git("rev-parse", "HEAD");
  await commitHunks(cwd, edits, new Set([8, 9]), () => true, tip);
  expect(await git("rev-parse", "HEAD~3")).toBe(tip);
  expect(await git("diff", tip, "HEAD")).toBe("");
  expect(await git("show", "HEAD~:file")).toBe("one\nkeep\n3");
});

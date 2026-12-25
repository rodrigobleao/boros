import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { type StreamId, StreamIdSchema } from "@boros/kernel";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { gitOutput } from "./git.ts";
import { GitWorkspaces } from "./git-workspaces.ts";
import { createRepository } from "./testing/index.ts";

const root = mkdtempSync(join(tmpdir(), "boros-hidden-folder-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const first = StreamIdSchema.parse("stream-1");
const second = StreamIdSchema.parse("stream-2");

let cases = 0;
let project: ProjectConfig;
let workspacesDir: string;
let hiddenDir: string;
let madeMeanwhileDir: string;

beforeEach(async () => {
  const folder = join(root, `case-${cases + 1}`);
  const linked = join(root, `linked-${++cases}`);
  mkdirSync(folder);
  symlinkSync(folder, linked);
  const repository = await createRepository(folder, { "README.md": "A shop.\n" });
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
  workspacesDir = join(linked, "workspaces");
  hiddenDir = join(linked, "workspaces-away");
  madeMeanwhileDir = join(linked, "workspaces-made-meanwhile");
});

function boros(): GitWorkspaces {
  return new GitWorkspaces(workspacesDir);
}

async function workInNoCommit(stream: StreamId): Promise<string> {
  const { path } = await boros().prepare(project, stream);
  writeFileSync(join(path, "README.md"), "A shop, half described.\n");
  writeFileSync(join(path, "notes.txt"), "left by a run\n");
  return path;
}

function expectWorkInNoCommit(path: string): void {
  expect(readFileSync(join(path, "README.md"), "utf8")).toBe("A shop, half described.\n");
  expect(readFileSync(join(path, "notes.txt"), "utf8")).toBe("left by a run\n");
}

async function recordOf(stream: StreamId): Promise<string[] | undefined> {
  const listed = await gitOutput(project.repository, ["worktree", "list", "--porcelain"]);
  const records = listed.split("\n\n").map((record) => record.split("\n"));
  return records.find(([worktree = ""]) => worktree.endsWith(`/workspaces/${stream}`));
}

async function isLocked(stream: StreamId): Promise<boolean> {
  const record = (await recordOf(stream)) ?? [];
  return record.some((line) => line === "locked" || line.startsWith("locked "));
}

describe("a workspace", () => {
  it("is locked from the moment it is made", async () => {
    await boros().prepare(project, first);
    expect(await isLocked(first)).toBe(true);
  });

  it("is made again locked, in the place of the record of a folder that was lost", async () => {
    await boros().prepare(project, first);
    rmSync(workspacesDir, { recursive: true, force: true });

    await boros().prepare(project, first);
    expect(await isLocked(first)).toBe(true);
    expect(readFileSync(join(workspacesDir, first, ".git"), "utf8")).toMatch(/\/worktrees\/stream-1\n$/);
  });
});

describe("a workspace whose folder of the workspaces is hidden for a moment", () => {
  it("is not forgotten by a prune, and has its work as it was when the folder is back", async () => {
    const path = await workInNoCommit(first);
    renameSync(workspacesDir, hiddenDir);
    await gitOutput(project.repository, ["worktree", "prune"]);
    renameSync(hiddenDir, workspacesDir);

    const next = boros();
    expect(await next.locate(project, first)).toEqual({ stream: first, path });
    expect(await next.reopen(project, first)).toEqual({ stream: first, path });
    expectWorkInNoCommit(path);
    expect(await recordOf(first)).toBeDefined();
  });

  it("keeps its record while an order is given for another stream, and finds its work when the folder is back", async () => {
    const path = await workInNoCommit(first);
    renameSync(workspacesDir, hiddenDir);

    await boros().prepare(project, second);
    expect(await isLocked(second)).toBe(true);
    expect(await isLocked(first)).toBe(true);
    renameSync(workspacesDir, madeMeanwhileDir);
    renameSync(hiddenDir, workspacesDir);

    expect(await boros().reopen(project, first)).toEqual({ stream: first, path });
    expectWorkInNoCommit(path);
  });
});

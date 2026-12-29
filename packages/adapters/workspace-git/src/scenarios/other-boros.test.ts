import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { StreamIdSchema } from "@boros/kernel";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { GitWorkspaces } from "../git-workspaces.ts";
import { createRepository } from "../testing/index.ts";
import { locked } from "../testing/left-at-work.ts";
import type { OtherBoros } from "../workspaces/at-work.ts";

const root = mkdtempSync(join(tmpdir(), "boros-other-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const stream = StreamIdSchema.parse("stream-1");

let cases = 0;
let folder: string;
let project: ProjectConfig;
let sharedLocks: string[];

beforeEach(async () => {
  folder = join(root, `case-${++cases}`);
  const repository = await createRepository(folder, { "README.md": "A shop.\n" });
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
  sharedLocks = locked([
    join(repository, "packed-refs.lock"),
    join(repository, "refs", "heads", "main.lock"),
    join(repository, "refs", "boros", "reviewed", "one.lock"),
  ]);
});

function boros(otherBoros?: OtherBoros): GitWorkspaces {
  const dir = join(folder, "workspaces");
  return new GitWorkspaces(dir, undefined, undefined, undefined, undefined, otherBoros);
}

describe("a lock on what the workspaces of a repository share, found the first time a boros works there", () => {
  it("stays when another boros may be at work, and goes when none is", async () => {
    await boros("may be at work").prepare(project, stream);
    expect(sharedLocks.filter((lock) => existsSync(lock))).toEqual(sharedLocks);

    await boros("none").prepare(project, stream);
    expect(sharedLocks.filter((lock) => existsSync(lock))).toEqual([]);
  });

  it("goes when nothing is said of another boros", async () => {
    await boros().prepare(project, stream);
    expect(sharedLocks.filter((lock) => existsSync(lock))).toEqual([]);
  });
});

describe("a lock on a workspace of its own, where another boros may be at work", () => {
  it("goes, and the locks on what the workspaces share stay", async () => {
    await boros().prepare(project, stream);
    const { repository } = project;
    const own = locked([
      join(repository, "worktrees", stream, "index.lock"),
      join(repository, "refs", "heads", "boros", `${stream}.lock`),
    ]);
    locked(sharedLocks);

    await boros("may be at work").prepare(project, stream);
    expect(own.filter((lock) => existsSync(lock))).toEqual([]);
    expect(sharedLocks.filter((lock) => existsSync(lock))).toEqual(sharedLocks);
  });
});

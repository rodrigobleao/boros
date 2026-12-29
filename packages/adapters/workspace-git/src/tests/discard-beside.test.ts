import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { StreamIdSchema } from "@boros/kernel";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GitWorkspaces } from "../git-workspaces.ts";
import { createRepository, watchingGit } from "../testing/index.ts";
import { locked } from "../testing/left-at-work.ts";
import { NOTHING_LEFT, streamsLeftIn } from "../testing/left-of-streams.ts";

vi.setConfig({ testTimeout: 60_000 });

const root = mkdtempSync(join(tmpdir(), "boros-discard-beside-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const first = StreamIdSchema.parse("stream-1");
const second = StreamIdSchema.parse("stream-2");

let cases = 0;
let folder: string;
let repository: string;
let project: ProjectConfig;
let unwatch = () => {};

function nextBoros(): GitWorkspaces {
  return new GitWorkspaces(join(folder, "workspaces"));
}

beforeEach(async () => {
  folder = join(root, `case-${++cases}`);
  repository = await createRepository(folder, { "README.md": "A shop.\n" });
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
});

afterEach(() => unwatch());

function everythingLeft() {
  return streamsLeftIn(join(folder, "workspaces"), repository);
}

describe("a stream that is discarded beside another", () => {
  it("leaves the workspace of another stream whose run removed the file that ties it to the repository", async () => {
    const boros = nextBoros();
    await boros.prepare(project, first);
    const other = await boros.prepare(project, second);
    writeFileSync(join(other.path, "notes.txt"), "left by a run\n");
    rmSync(join(other.path, ".git"));

    await boros.discard(project, first);
    expect((await everythingLeft()).registrations).toEqual([second]);
    await boros.reopen(project, second);
    expect(readFileSync(join(other.path, "notes.txt"), "utf8")).toBe("left by a run\n");
  });

  it("leaves a stream whose name starts as its own does, and the data of a worktree that names no folder", async () => {
    const boros = nextBoros();
    const longer = StreamIdSchema.parse("stream-10");
    await boros.prepare(project, first);
    await boros.prepare(project, longer);
    const unnamed = join(repository, "worktrees", "stream-3");
    mkdirSync(unnamed);

    await boros.discard(project, first);
    const left = await everythingLeft();
    expect(left.folders).toEqual([longer]);
    expect(left.registrations).toEqual([longer, "stream-3"]);
    expect(left.names).toEqual(["refs/heads/boros/stream-10", "refs/heads/main"]);
  });

  it("leaves the data of the worktree of another stream when the folders of both are gone", async () => {
    const boros = nextBoros();
    const own = await boros.prepare(project, first);
    const other = await boros.prepare(project, second);
    for (const { path } of [own, other]) rmSync(path, { recursive: true });

    await boros.discard(project, first);
    expect((await everythingLeft()).registrations).toEqual([second]);
  });

  it("gives back the data of its worktree also where git had to give that another name", async () => {
    const boros = nextBoros();
    const unfinished = join(repository, "worktrees", first);
    mkdirSync(unfinished, { recursive: true });
    writeFileSync(join(unfinished, "locked"), "initializing");
    await boros.prepare(project, first);
    expect((await everythingLeft()).registrations).toEqual([first, "stream-11"]);

    await boros.discard(project, first);
    expect(await everythingLeft()).toEqual(NOTHING_LEFT);
  });

  it("waits for its turn: a workspace that is being made in the same repository is made whole", async () => {
    const boros = nextBoros();
    await boros.prepare(project, first);
    const record = join(folder, "orders.txt");
    unwatch = watchingGit(join(folder, "watching"), {
      before: `case "$*" in *"worktree add"*) echo adding >> '${record}'; sleep 0.3 ;; *"update-ref -d"*) echo removing >> '${record}'; sleep 0.1 ;; esac`,
      after: `case "$*" in *"worktree add"*) echo added >> '${record}' ;; esac`,
    });

    await Promise.all([boros.prepare(project, second), boros.discard(project, first)]);
    const orders = readFileSync(record, "utf8").trim().split("\n");
    const runs = orders.filter((order, place) => order !== orders[place - 1]);
    expect([
      ["adding", "added", "removing"],
      ["removing", "adding", "added"],
    ]).toContainEqual(runs);
    expect((await everythingLeft()).folders).toEqual([second]);
  });
});

describe("a workspace that another boros made again after this one discarded it", () => {
  it("is made ready again: the lock that the other left when it died is removed", async () => {
    const boros = nextBoros();
    await boros.prepare(project, first);
    await boros.discard(project, first);
    await nextBoros().prepare(project, first);
    const [lock = ""] = locked([join(repository, "worktrees", first, "index.lock")]);

    await boros.prepare(project, first);
    expect(existsSync(lock)).toBe(false);
  });
});

describe("a lock on the branch of a stream that appears where this boros already works", () => {
  it("is not removed: the order fails and says that the branch is left, and the next order discards it", async () => {
    const boros = nextBoros();
    await boros.prepare(project, first);
    const [lock = ""] = locked([join(repository, "refs/heads/boros/stream-1.lock")]);

    await expect(boros.discard(project, first)).rejects.toThrow(
      `${repository} still keeps refs/heads/boros/stream-1 of`,
    );
    expect(existsSync(lock)).toBe(true);
    await boros.discard(project, first);
    expect(await everythingLeft()).toEqual(NOTHING_LEFT);
  });
});

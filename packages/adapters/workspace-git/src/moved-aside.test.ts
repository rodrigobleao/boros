import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { type ProjectConfig, ProjectConfigSchema, saidBy } from "@boros/application";
import { handClock, RecordedTroubles } from "@boros/application/testing";
import { StreamIdSchema } from "@boros/kernel";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { git, gitOutput } from "./git.ts";
import { GitWorkspaces } from "./git-workspaces.ts";
import { commitAt, commitLikeARun, createRepository, watchingGit } from "./testing/index.ts";

const root = mkdtempSync(join(tmpdir(), "boros-moved-aside-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const first = StreamIdSchema.parse("stream-1");
const second = StreamIdSchema.parse("stream-2");
const MOMENT = Date.parse("2026-12-25T10:30:00.000Z");
const ABOUT = "the workspace of the stream stream-1 of the project shop";

let cases = 0;
let project: ProjectConfig;
let workspacesDir: string;
let troubles: RecordedTroubles;
let unwatch = () => {};
afterEach(() => unwatch());

beforeEach(async () => {
  const folder = join(root, `case-${++cases}`);
  const repository = await createRepository(folder, { "README.md": "A shop.\n" });
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
  workspacesDir = resolve(folder, "workspaces");
  troubles = new RecordedTroubles();
});

function boros(): GitWorkspaces {
  return new GitWorkspaces(workspacesDir, undefined, undefined, undefined, {
    troubles,
    clock: handClock(MOMENT),
  });
}

async function workInNoCommit(): Promise<string> {
  const { path } = await boros().prepare(project, first);
  writeFileSync(join(path, "README.md"), "A shop, half described.\n");
  writeFileSync(join(path, "notes.txt"), "left by a run\n");
  return path;
}

function forgetWorkspace(path: string): void {
  const gitDir = readFileSync(join(path, ".git"), "utf8").replace("gitdir: ", "").trim();
  rmSync(gitDir, { recursive: true, force: true });
}

async function expectFreshWorkspaceAt(path: string): Promise<void> {
  expect(readFileSync(join(path, "README.md"), "utf8")).toBe("A shop.\n");
  expect(existsSync(join(path, "notes.txt"))).toBe(false);
  expect(await gitOutput(path, ["branch", "--show-current"])).toBe("boros/stream-1");
}

function movedAsideTelling(path: string, aside: string) {
  return {
    about: ABOUT,
    wrong: [
      `The folder ${path} was found at the place of the workspace of the stream stream-1 of the project shop, and the repository did not know it. It is now at ${aside}, where boros leaves it for its owner to look at and remove.`,
    ],
  };
}

describe("a folder at the place of a workspace that the repository does not know", () => {
  it("keeps the folder that was there aside, with its work, and tells it once", async () => {
    const path = await workInNoCommit();
    forgetWorkspace(path);

    expect(await boros().prepare(project, first)).toEqual({ stream: first, path });
    await expectFreshWorkspaceAt(path);
    const aside = join(workspacesDir, ".moved-aside-stream-1-2026-12-25T10-30-00.000Z");
    expect(readFileSync(join(aside, "README.md"), "utf8")).toBe("A shop, half described.\n");
    expect(readFileSync(join(aside, "notes.txt"), "utf8")).toBe("left by a run\n");
    expect(troubles.told).toEqual([movedAsideTelling(path, aside)]);
  });

  it("moves nothing and tells nothing when the order is given once more", async () => {
    const path = await workInNoCommit();
    forgetWorkspace(path);

    expect(await boros().reopen(project, first)).toEqual({ stream: first, path });
    expect(await boros().reopen(project, first)).toEqual({ stream: first, path });
    await boros().prepare(project, first);
    await expectFreshWorkspaceAt(path);
    const aside = join(workspacesDir, ".moved-aside-stream-1-2026-12-25T10-30-00.000Z");
    expect(readdirSync(workspacesDir).sort()).toEqual([
      ".moved-aside-stream-1-2026-12-25T10-30-00.000Z",
      "stream-1",
    ]);
    expect(troubles.told).toEqual([movedAsideTelling(path, aside)]);
  });

  it("keeps both folders moved aside for the same stream at the same moment", async () => {
    const path = await workInNoCommit();
    forgetWorkspace(path);
    await boros().prepare(project, first);
    writeFileSync(join(path, "second.txt"), "left by the next run\n");
    forgetWorkspace(path);

    await boros().prepare(project, first);
    await expectFreshWorkspaceAt(path);
    const before = join(workspacesDir, ".moved-aside-stream-1-2026-12-25T10-30-00.000Z");
    const after = join(workspacesDir, ".moved-aside-stream-1-2026-12-25T10-30-00.000Z-2");
    expect(readFileSync(join(before, "notes.txt"), "utf8")).toBe("left by a run\n");
    expect(existsSync(join(before, "second.txt"))).toBe(false);
    expect(readFileSync(join(after, "second.txt"), "utf8")).toBe("left by the next run\n");
    expect(troubles.told).toEqual([movedAsideTelling(path, before), movedAsideTelling(path, after)]);
  });

  it("fails the order with its path and what the system said when it cannot be moved, and stays", async () => {
    const path = await workInNoCommit();
    forgetWorkspace(path);
    chmodSync(workspacesDir, 0o555);
    let failure: unknown;
    try {
      failure = await boros()
        .prepare(project, first)
        .catch((error: unknown) => error);
    } finally {
      chmodSync(workspacesDir, 0o755);
    }

    const aside = join(workspacesDir, ".moved-aside-stream-1-2026-12-25T10-30-00.000Z");
    const left = `The folder ${path}, at the place of the workspace of the stream stream-1, which the repository does not know, could not be moved aside to ${aside}, and is left where it is: `;
    expect(failure).toBeInstanceOf(Error);
    expect(saidBy(failure).startsWith(left)).toBe(true);
    expect(saidBy(failure).length).toBeGreaterThan(left.length);
    expect(readFileSync(join(path, "notes.txt"), "utf8")).toBe("left by a run\n");
    expect(existsSync(aside)).toBe(false);
    expect(troubles.told).toEqual([]);
  });

  it("fails the order, and moves and removes nothing, when the system cannot say whether a folder is there", async () => {
    const path = await workInNoCommit();
    forgetWorkspace(path);
    chmodSync(workspacesDir, 0o666);
    let failure: unknown;
    try {
      failure = await boros()
        .prepare(project, first)
        .catch((error: unknown) => error);
    } finally {
      chmodSync(workspacesDir, 0o755);
    }

    expect(failure).toHaveProperty("code", "EACCES");
    expect(readFileSync(join(path, "notes.txt"), "utf8")).toBe("left by a run\n");
    expect(readdirSync(workspacesDir)).toEqual(["stream-1"]);
    expect(troubles.told).toEqual([]);
  });

  it("makes the workspace when a boros that died right after the move gives the order again", async () => {
    const path = await workInNoCommit();
    forgetWorkspace(path);
    const aside = join(workspacesDir, ".moved-aside-stream-1-2026-12-25T10-30-00.000Z");
    renameSync(path, aside);

    expect(await boros().prepare(project, first)).toEqual({ stream: first, path });
    await expectFreshWorkspaceAt(path);
    expect(readFileSync(join(aside, "notes.txt"), "utf8")).toBe("left by a run\n");
    expect(troubles.told).toEqual([]);
  });
});

async function workspaceRecordPaths(): Promise<string[]> {
  const listed = await gitOutput(project.repository, ["worktree", "list", "--porcelain"]);
  const lines = listed.split("\n").filter((line) => line.startsWith("worktree "));
  return lines.slice(1).map((line) => line.slice("worktree ".length));
}

describe("the folder of the workspaces, once it is at another path", () => {
  it("lets a stream that had a workspace at the old path be opened again, with its folder kept aside", async () => {
    await workInNoCommit();
    const old = workspacesDir;
    workspacesDir = join(dirname(old), "elsewhere");
    renameSync(old, workspacesDir);
    const path = join(workspacesDir, "stream-1");

    expect(await boros().reopen(project, first)).toEqual({ stream: first, path });
    expect(await boros().reopen(project, first)).toEqual({ stream: first, path });
    await expectFreshWorkspaceAt(path);
    const aside = join(workspacesDir, ".moved-aside-stream-1-2026-12-25T10-30-00.000Z");
    expect(readFileSync(join(aside, "notes.txt"), "utf8")).toBe("left by a run\n");
    expect(troubles.told).toEqual([movedAsideTelling(path, aside)]);
    expect((await workspaceRecordPaths()).map((each) => each.endsWith("/elsewhere/stream-1"))).toEqual([
      true,
    ]);
  });

  it.each([
    ["a rebase", [["rebase", "--exec", "false", "HEAD~1"]]],
    [
      "a bisect",
      [
        ["bisect", "start"],
        ["bisect", "bad"],
        ["bisect", "good", "HEAD~2"],
      ],
    ],
  ])("lets a stream be opened again whose run left %s half done at the old path", async (_what, orders) => {
    const left = await workInNoCommit();
    await commitLikeARun(left, "Describe the shop");
    writeFileSync(join(left, "prices.txt"), "10\n");
    await commitLikeARun(left, "Add the prices");
    for (const order of orders) await git(left, order);
    expect(await gitOutput(left, ["branch", "--show-current"])).toBe("");
    const tip = await commitAt(project.repository, "boros/stream-1");
    const old = workspacesDir;
    workspacesDir = join(dirname(old), "elsewhere");
    renameSync(old, workspacesDir);
    const path = join(workspacesDir, "stream-1");

    expect(await boros().prepare(project, first)).toEqual({ stream: first, path });
    expect(await boros().prepare(project, first)).toEqual({ stream: first, path });
    expect(await gitOutput(path, ["branch", "--show-current"])).toBe("boros/stream-1");
    expect(await commitAt(path, "HEAD")).toBe(tip);
    const aside = join(workspacesDir, ".moved-aside-stream-1-2026-12-25T10-30-00.000Z");
    expect(troubles.told).toEqual([movedAsideTelling(path, aside)]);
  });

  it("does not forget the workspace of another stream that was at the old path", async () => {
    await workInNoCommit();
    await boros().prepare(project, second);
    const old = workspacesDir;
    workspacesDir = join(dirname(old), "elsewhere");
    renameSync(old, join(dirname(old), "away"));

    await boros().prepare(project, first);
    const places = (await workspaceRecordPaths()).map((each) => each.split("/").slice(-2).join("/"));
    expect(places.sort()).toEqual(["elsewhere/stream-1", "workspaces/stream-2"]);
  });

  it("does not forget a workspace of the stream whose folder is still at the old path", async () => {
    const left = await workInNoCommit();
    workspacesDir = join(dirname(workspacesDir), "elsewhere");

    await expect(boros().reopen(project, first)).rejects.toThrow("boros/stream-1");
    expect(readFileSync(join(left, "notes.txt"), "utf8")).toBe("left by a run\n");
    expect((await workspaceRecordPaths()).map((each) => each.endsWith("/workspaces/stream-1"))).toEqual([
      true,
    ]);
    expect(troubles.told).toEqual([]);
  });
});

describe("a workspace whose folder comes back while an order for its stream waits", () => {
  it("is opened as it is, with its work, and is neither removed nor moved aside", async () => {
    const path = await workInNoCommit();
    const away = join(dirname(workspacesDir), "away");
    renameSync(path, away);
    unwatch = watchingGit(join(dirname(workspacesDir), "watching"), {
      after: `case "$*" in *"for-each-ref refs/boros/shelved/boros/stream-1"*) if [ -e '${away}' ]; then mv '${away}' '${path}'; fi ;; esac`,
    });

    expect(await boros().reopen(project, first)).toEqual({ stream: first, path });
    expect(readFileSync(join(path, "notes.txt"), "utf8")).toBe("left by a run\n");
    expect(readFileSync(join(path, "README.md"), "utf8")).toBe("A shop, half described.\n");
    expect(readdirSync(workspacesDir)).toEqual(["stream-1"]);
    expect(troubles.told).toEqual([]);
  });
});

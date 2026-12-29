import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { GitWorkspaces } from "../../git-workspaces.ts";
import { git, gitOutput } from "../../shared/git.ts";
import { commitAt, createRepository, messageAt, watchingGit } from "../../testing/index.ts";

const root = mkdtempSync(join(tmpdir(), "boros-shelf-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const first = StreamIdSchema.parse("stream-1");
const second = StreamIdSchema.parse("stream-2");
const label = { ask: 1, step: 0, attempt: 1, title: "Add the model" };
const SHELF = "refs/boros/shelved/boros/stream-1";
const BRANCH = "refs/heads/boros/stream-1";

let cases = 0;
let folder: string;
let project: ProjectConfig;
let workspaces: GitWorkspaces;
/** The folder of the workspace of the first stream, and the data that git keeps of it. */
let path: string;
let data: string;
/** Takes away the program that a test put before git. */
let unwatch = () => {};
afterEach(() => unwatch());

beforeEach(async () => {
  folder = join(root, `case-${++cases}`);
  const files = { "README.md": "A shop.\n", "old.txt": "to go\n", ".gitignore": "node_modules\n" };
  const repository = await createRepository(folder, files);
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
  workspaces = new GitWorkspaces(join(folder, "workspaces"));
  path = join(folder, "workspaces", first);
  data = join(repository, "worktrees", first);
});

/**
 * The first stream in the middle of its second step: a step is sealed, and the folder holds a file
 * changed, a file removed, a new file in a new folder, and packages that the project ignores.
 * Answers the commit of the step.
 */
async function midway(): Promise<string> {
  await workspaces.prepare(project, first);
  writeFileSync(join(path, "model.txt"), "a book\n");
  const sealed = await workspaces.seal(project, first, label);
  writeFileSync(join(path, "README.md"), "A shop, half described.\n");
  rmSync(join(path, "old.txt"));
  mkdirSync(join(path, "notes"));
  writeFileSync(join(path, "notes", "new.txt"), "left by a run\n");
  mkdirSync(join(path, "node_modules"));
  writeFileSync(join(path, "node_modules", "package.js"), "installed\n");
  return sealed;
}

/** What git says is loose in the folder, a line for each file, and what is staged there. */
async function looseIn(): Promise<{ loose: string[]; staged: string }> {
  const status = await gitOutput(path, ["status", "--porcelain", "--untracked-files=all"]);
  // What git prints is trimmed, so the first line has lost the space that says "not staged".
  const loose = status.split("\n").map((line) => line.trim());
  return { loose: loose.sort(), staged: await gitOutput(path, ["diff", "--cached", "--name-only"]) };
}

const MIDWAY = { loose: ["?? notes/new.txt", "D old.txt", "M README.md"], staged: "" };

/** Whether the repository has something under a name. */
async function holds(name: string): Promise<boolean> {
  return (await git(project.repository, ["rev-parse", "--verify", "--quiet", name])).ok;
}

/** What is left of the workspace of the first stream: its folder, its entry in the repository, its shelf. */
async function leftOf() {
  const listed = await gitOutput(project.repository, ["worktree", "list", "--porcelain"]);
  return {
    folder: existsSync(path),
    registered: listed.includes(`workspaces/${first}\n`),
    shelf: await holds(SHELF),
  };
}

const SHELVED = { folder: false, registered: false, shelf: true };
const IN_ITS_FOLDER = { folder: true, registered: true, shelf: false };

/** The number of a process that is gone. */
async function gone(): Promise<number | undefined> {
  const child = spawn("true");
  await once(child, "exit");
  return child.pid;
}

describe("the workspace of a stream that is shelved", () => {
  it("is kept as a commit beside the branch, of what a seal would commit, and its folder is given back", async () => {
    const sealed = await midway();
    await workspaces.shelve(project, first);

    expect(await leftOf()).toEqual(SHELVED);
    expect(await messageAt(project.repository, SHELF)).toBe("The shelf of boros/stream-1");
    expect(await commitAt(project.repository, `${SHELF}~1`)).toBe(sealed);
    expect(await commitAt(project.repository, BRANCH)).toBe(sealed);
    const kept = await gitOutput(project.repository, ["ls-tree", "-r", "--name-only", SHELF]);
    expect(kept.split("\n")).toEqual([".gitignore", "README.md", "model.txt", "notes/new.txt"]);
  });

  it("comes back as it was: on its branch, with what no commit holds loose and nothing staged, and without what the project ignores", async () => {
    const sealed = await midway();
    // The candidate of a round is kept too, of what the folder held before the run went on.
    await workspaces.candidate(project, first, EffectIdSchema.parse("round-1"));
    writeFileSync(join(path, "README.md"), "A shop, described.\n");
    await workspaces.shelve(project, first);

    expect(await workspaces.reopen(project, first)).toEqual({ stream: first, path });
    expect(await leftOf()).toEqual(IN_ITS_FOLDER);
    expect(await looseIn()).toEqual(MIDWAY);
    expect(readFileSync(join(path, "README.md"), "utf8")).toBe("A shop, described.\n");
    expect(readFileSync(join(path, "notes", "new.txt"), "utf8")).toBe("left by a run\n");
    expect(readFileSync(join(path, "model.txt"), "utf8")).toBe("a book\n");
    expect(existsSync(join(path, "node_modules"))).toBe(false);
    expect(await gitOutput(path, ["symbolic-ref", "HEAD"])).toBe(BRANCH);
    expect(await gitOutput(path, ["rev-parse", "HEAD"])).toBe(sealed);
  });

  it("is none for a stream that has no workspace, which is left as it is", async () => {
    await workspaces.shelve(project, second);

    expect(await holds("refs/boros/shelved/boros/stream-2")).toBe(false);
    expect(await holds("refs/heads/boros/stream-2")).toBe(false);
    expect(existsSync(join(folder, "workspaces", second))).toBe(false);
  });

  it("is brought back for the files that git tracks to be listed", async () => {
    await midway();
    await workspaces.shelve(project, first);

    expect(await workspaces.tracked(project, first)).toEqual([
      ".gitignore",
      "README.md",
      "model.txt",
      "old.txt",
    ]);
    expect(await looseIn()).toEqual(MIDWAY);
  });

  it("is brought back once when two orders need its folder at the same time", async () => {
    await midway();
    await workspaces.shelve(project, first);

    const [reopened] = await Promise.all([
      workspaces.reopen(project, first),
      workspaces.tracked(project, first),
    ]);
    expect(reopened).toEqual({ stream: first, path });
    expect(await leftOf()).toEqual(IN_ITS_FOLDER);
    expect(await looseIn()).toEqual(MIDWAY);
  });

  it("is asked about without the turn of the repository, so a stream that has its folder waits for no other", async () => {
    await midway();
    const { path: other } = await workspaces.prepare(project, second);
    writeFileSync(join(other, "endpoint.txt"), "GET /books\n");
    const sealed = await workspaces.seal(project, second, label);
    // The way of the other stream into the trunk holds the turn, and stands still until it is let go on.
    const [held, go] = [join(folder, "held"), join(folder, "go")];
    // It also goes on once the folder of the test is gone, so that it never outlives a test that failed.
    const standing = `touch '${held}'; while [ -e '${held}' ] && [ ! -e '${go}' ]; do sleep 0.05; done`;
    unwatch = watchingGit(join(folder, "watching"), {
      before: `case "$*" in *"rev-parse refs/heads/main") ${standing} ;; esac`,
    });
    const entering = workspaces.integrate(project, second, sealed);
    while (!existsSync(held)) await sleep(10);

    expect(await workspaces.locate(project, first)).toEqual({ stream: first, path });
    writeFileSync(go, "");
    expect(await entering).toEqual({ kind: "merged", commit: sealed });
  });

  it("is made ready first: what a boros that is gone left on record there does not keep it from being shelved", async () => {
    await midway();
    writeFileSync(join(data, "boros-at-work", `${await gone()}.${await gone()}`), "");

    await new GitWorkspaces(join(folder, "workspaces")).shelve(project, first);
    expect(await leftOf()).toEqual(SHELVED);
  });
});

describe("a workspace with a folder in it that nobody may write in", () => {
  /** A folder two levels down that holds a file and lets nobody write in it, as the store of a package manager is. */
  function closedFolder(): string {
    const closed = join(path, "notes", "closed");
    mkdirSync(closed);
    writeFileSync(join(closed, "kept.txt"), "read only\n");
    chmodSync(closed, 0o555);
    return closed;
  }

  it("is shelved all the same: the folder is made writable and removed, and comes back with what it held", async () => {
    await midway();
    closedFolder();

    await workspaces.shelve(project, first);
    expect(await leftOf()).toEqual(SHELVED);
    await workspaces.reopen(project, first);
    expect(readFileSync(join(path, "notes", "closed", "kept.txt"), "utf8")).toBe("read only\n");
  });

  it("is made again from the shelf when a boros died before it removed the folder", async () => {
    await midway();
    const closed = closedFolder();
    unwatch = watchingGit(join(folder, "watching"), {
      after: 'case "$*" in *"update-ref refs/boros/shelved/"*) exit 128 ;; esac',
    });
    await expect(workspaces.shelve(project, first)).rejects.toThrow(/failed in/);
    unwatch();
    expect(existsSync(closed)).toBe(true);

    await new GitWorkspaces(join(folder, "workspaces")).reopen(project, first);
    expect(await leftOf()).toEqual(IN_ITS_FOLDER);
    expect(readFileSync(join(closed, "kept.txt"), "utf8")).toBe("read only\n");
  });

  it("fails the order with the path and what to do when the folder still does not go, and loses nothing", async () => {
    await midway();
    // Nothing may be removed from the folder that holds the workspaces: the folder of the stream stays.
    chmodSync(join(folder, "workspaces"), 0o555);
    try {
      await expect(workspaces.shelve(project, first)).rejects.toThrow(
        new RegExp(
          `^The folder ${path} could not be removed, also with everything in it made writable\\. Remove it by hand, and give the order again\\. The system said: Error: E[A-Z]+: .*${path}'$`,
        ),
      );
    } finally {
      chmodSync(join(folder, "workspaces"), 0o755);
    }
    expect(await holds(SHELF)).toBe(true);

    await workspaces.reopen(project, first);
    expect(await leftOf()).toEqual(IN_ITS_FOLDER);
    expect(await looseIn()).toEqual(MIDWAY);
  });
});

describe("the workspace of another stream, while one is shelved", () => {
  it("is not forgotten by the repository when its run removed the file that ties it to its data, and keeps its work", async () => {
    await midway();
    const { path: other } = await workspaces.prepare(project, second);
    writeFileSync(join(other, "loose.txt"), "in no commit\n");
    rmSync(join(other, ".git"));
    const kept = join(project.repository, "worktrees", second);

    await workspaces.shelve(project, first);
    expect(await leftOf()).toEqual(SHELVED);
    expect(existsSync(join(kept, "gitdir"))).toBe(true);
    await workspaces.reopen(project, second);
    expect(readFileSync(join(other, "loose.txt"), "utf8")).toBe("in no commit\n");
  });
});

describe("the gits that bring a shelved workspace back", () => {
  it("are on record in its data while they run, from the first one", async () => {
    await midway();
    await workspaces.shelve(project, first);
    const seen = join(folder, "on-record");
    // The record is written right after git starts: it is looked for a few times before it is said not to be there.
    const looked = `for try in 1 2 3 4 5 6 7 8 9 10; do ls "$GIT_DIR/boros-at-work" 2>/dev/null | grep -q . && touch '${seen}' && break; sleep 0.05; done`;
    unwatch = watchingGit(join(folder, "watching"), {
      before: `case "$*" in *"read-tree --reset"*) ${looked} ;; esac`,
    });

    await workspaces.reopen(project, first);
    expect(existsSync(seen)).toBe(true);
    expect(await looseIn()).toEqual(MIDWAY);
  });
});

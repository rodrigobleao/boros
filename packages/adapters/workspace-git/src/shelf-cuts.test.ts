import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { RecordedTroubles } from "@boros/application/testing";
import { StreamIdSchema } from "@boros/kernel";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { git, gitOutput } from "./git.ts";
import { GitWorkspaces } from "./git-workspaces.ts";
import { createRepository, watchingGit } from "./testing/index.ts";

const root = mkdtempSync(join(tmpdir(), "boros-shelf-cuts-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const first = StreamIdSchema.parse("stream-1");
const second = StreamIdSchema.parse("stream-2");
const label = { ask: 1, step: 0, attempt: 1, title: "Lower the price" };
const SHELF = "refs/boros/shelved/boros/stream-1";

let cases = 0;
let folder: string;
let project: ProjectConfig;
let path: string;
let troubles: RecordedTroubles;
/** Takes away the program that a test put before git. */
let unwatch = () => {};
afterEach(() => unwatch());
afterEach(() => expect(troubles.told).toEqual([]));

/** A boros that works on the workspaces of this case: each one stands for a process, and the next for the one after it died. */
function boros(): GitWorkspaces {
  return new GitWorkspaces(join(folder, "workspaces"), undefined, undefined, undefined, { troubles });
}

beforeEach(async () => {
  folder = join(root, `case-${++cases}`);
  const repository = await createRepository(folder, { "README.md": "A shop.\n", "prices.txt": "10\n" });
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
  path = join(folder, "workspaces", first);
  troubles = new RecordedTroubles();
});

/** The first stream in the middle of a step: a file changed, a file removed and a new one, in no commit. */
async function midway(): Promise<void> {
  await boros().prepare(project, first);
  writeFileSync(join(path, "README.md"), "A shop, half described.\n");
  rmSync(join(path, "prices.txt"));
  mkdirSync(join(path, "notes"));
  writeFileSync(join(path, "notes", "new.txt"), "left by a run\n");
}

/** What the folder holds that no commit holds, a line for each file, what is staged there, and whether the shelf is named. */
async function found() {
  const status = await gitOutput(path, ["status", "--porcelain", "--untracked-files=all"]);
  const loose = status.split("\n").map((line) => line.trim());
  const staged = await gitOutput(path, ["diff", "--cached", "--name-only"]);
  const shelf = (await git(project.repository, ["rev-parse", "--verify", "--quiet", SHELF])).ok;
  return { loose: loose.sort(), staged, shelf };
}

const WHOLE = { loose: ["?? notes/new.txt", "D prices.txt", "M README.md"], staged: "" };

/** Makes the git that boros asks for fail before it does anything, when what it is asked matches a pattern of the shell. */
function dyingBefore(asked: string): void {
  unwatch = watchingGit(join(folder, "watching"), {
    before: `case "$*" in ${asked}) echo "fatal: no room left" >&2; exit 128 ;; esac`,
  });
}

/** Makes the git that boros asks for do its work and then be taken for failed: the process died before it knew. */
function dyingAfter(asked: string): void {
  unwatch = watchingGit(join(folder, "watching"), {
    after: `case "$*" in ${asked}) exit 128 ;; esac`,
  });
}

describe("a boros that dies while it shelves a workspace", () => {
  it.each([
    ["while it reads the folder", '*"add --all"*'],
    ["before the commit of the shelf is made", '*"commit-tree"*'],
    ["right after that commit is made", '*"commit-tree"*'],
    ["before the shelf is named", '*"update-ref refs/boros/shelved/"*'],
  ])("leaves the folder whole and no shelf %s, and the order given again shelves it", async (when, asked) => {
    await midway();
    if (when.startsWith("right after")) dyingAfter(asked);
    else dyingBefore(asked);
    await expect(boros().shelve(project, first)).rejects.toThrow(/failed in/);
    unwatch();
    expect(await found()).toEqual({ ...WHOLE, shelf: false });

    await boros().shelve(project, first);
    expect(existsSync(path)).toBe(false);
    await boros().reopen(project, first);
    expect(await found()).toEqual({ ...WHOLE, shelf: false });
  });

  it("right after the shelf is named leaves the shelf to answer for the stream: given again, the order keeps nothing of half a folder", async () => {
    await midway();
    dyingAfter('*"update-ref refs/boros/shelved/"*');
    await expect(boros().shelve(project, first)).rejects.toThrow(/failed in/);
    unwatch();
    // Half of the folder was removed by then, as far as the next boros can tell.
    rmSync(join(path, "notes"), { recursive: true });
    rmSync(join(path, "README.md"));

    await boros().shelve(project, first);
    expect(existsSync(path)).toBe(false);
    await boros().reopen(project, first);
    expect(await found()).toEqual({ ...WHOLE, shelf: false });
    expect(readFileSync(join(path, "README.md"), "utf8")).toBe("A shop, half described.\n");
  });

  it("with half the folder removed has the folder made again from the shelf by the order that needs it", async () => {
    await midway();
    dyingAfter('*"update-ref refs/boros/shelved/"*');
    await expect(boros().shelve(project, first)).rejects.toThrow(/failed in/);
    unwatch();
    rmSync(join(path, "notes"), { recursive: true });
    writeFileSync(join(path, "junk.txt"), "what a removal that was cut short never leaves, and still\n");

    expect(await boros().locate(project, first)).toEqual({ stream: first, path });
    expect(await found()).toEqual({ ...WHOLE, shelf: false });
  });

  it("before it removed what the repository keeps of the folder leaves the stream shelved, and the folder comes back for the order that needs it", async () => {
    await midway();
    const data = join(project.repository, "worktrees", first);
    await boros().shelve(project, first);
    expect(existsSync(data)).toBe(false);
    // What the repository kept of the folder is still there, as far as the next boros can tell.
    mkdirSync(data, { recursive: true });
    writeFileSync(join(data, "gitdir"), `${join(path, ".git")}\n`);
    writeFileSync(join(data, "locked"), "");

    // Nothing of the folder is left to remove, so the order given again leaves all as it is.
    await boros().shelve(project, first);
    expect((await git(project.repository, ["rev-parse", "--verify", "--quiet", SHELF])).ok).toBe(true);
    await boros().reopen(project, first);
    expect(await found()).toEqual({ ...WHOLE, shelf: false });
  });
});

describe("a boros that dies while it brings a shelved workspace back", () => {
  it.each([
    ["while the workspace is made again", "before", '*"worktree add"*'],
    ["right after the workspace is made again", "after", '*"worktree add"*'],
    ["before the files of the shelf are written", "before", '*"read-tree --reset"*'],
    ["right after they are written", "after", '*"read-tree --reset"*'],
    ["right after nothing is staged any more", "after", '*"fsmonitor=false reset"'],
    ["before the shelf is forgotten", "before", '*"update-ref -d refs/boros/shelved/"*'],
  ])(
    "leaves the shelf named %s, and the order given again brings it all back",
    async (_when, moment, asked) => {
      await midway();
      await boros().shelve(project, first);
      if (moment === "after") dyingAfter(asked);
      else dyingBefore(asked);
      await expect(boros().reopen(project, first)).rejects.toThrow(/failed in/);
      unwatch();
      expect((await git(project.repository, ["rev-parse", "--verify", "--quiet", SHELF])).ok).toBe(true);

      expect(await boros().reopen(project, first)).toEqual({ stream: first, path });
      expect(await found()).toEqual({ ...WHOLE, shelf: false });
    },
  );

  it("midway leaves a stream that the order to shelve, given in the place of the other, shelves again with nothing lost", async () => {
    await midway();
    await boros().shelve(project, first);
    dyingAfter('*"worktree add"*');
    await expect(boros().reopen(project, first)).rejects.toThrow(/failed in/);
    unwatch();
    // The folder is there by now, with the files of the branch and none of what the shelf holds.
    expect(existsSync(join(path, "prices.txt"))).toBe(true);

    await boros().shelve(project, first);
    expect(existsSync(path)).toBe(false);
    await boros().reopen(project, first);
    expect(await found()).toEqual({ ...WHOLE, shelf: false });
  });

  it("right after the shelf is forgotten leaves the folder to answer for the stream: what a run writes there next stays", async () => {
    await midway();
    await boros().shelve(project, first);
    dyingAfter('*"update-ref -d refs/boros/shelved/"*');
    await expect(boros().reopen(project, first)).rejects.toThrow(/failed in/);
    unwatch();
    expect(await found()).toEqual({ ...WHOLE, shelf: false });
    writeFileSync(join(path, "later.txt"), "written by the run that went on\n");

    await boros().reopen(project, first);
    expect(readFileSync(join(path, "later.txt"), "utf8")).toBe("written by the run that went on\n");
  });
});

describe("a git that cannot say whether a stream is shelved", () => {
  it("fails the order, and is not taken for a stream that is not shelved: no folder is made in the place of the shelf", async () => {
    await midway();
    await boros().shelve(project, first);
    dyingBefore('*"for-each-ref refs/boros/shelved/"*');
    await expect(boros().reopen(project, first)).rejects.toThrow(/for-each-ref .* failed in/);
    await expect(boros().shelve(project, first)).resolves.toBeUndefined();
    unwatch();
    expect(existsSync(path)).toBe(false);

    await boros().reopen(project, first);
    expect(await found()).toEqual({ ...WHOLE, shelf: false });
  });
});

describe("a replanting that began and did not end, in a workspace that is then shelved", () => {
  it("is done again when the stream goes on, as it would have been in its folder", async () => {
    const work = async (stream: typeof first, price: string) => {
      const { path: where } = await boros().prepare(project, stream);
      writeFileSync(join(where, "prices.txt"), price);
      return boros().seal(project, stream, label);
    };
    const lowered = await work(first, "8\n");
    const raised = await work(second, "12\n");
    expect(await boros().integrate(project, second, raised)).toMatchObject({ kind: "merged" });
    expect(await boros().integrate(project, first, lowered)).toEqual({ kind: "conflict" });
    dyingBefore('*"merge --squash"*');
    await expect(boros().replant(project, first)).rejects.toThrow();
    unwatch();

    await boros().shelve(project, first);
    expect(existsSync(path)).toBe(false);
    const again = boros();
    await again.reopen(project, first);
    expect(readFileSync(join(path, "prices.txt"), "utf8")).toMatch(
      /^<{7} [^\n]*\n12\n={7}\n8\n>{7} [^\n]*\n$/,
    );
    expect(await again.marksLeft(project, first)).toHaveLength(2);
  });

  it("that ended is not taken for one that did not, when a boros dies right after the shelf is forgotten: what a run settled since stays", async () => {
    await boros().prepare(project, first);
    writeFileSync(join(path, "notes.txt"), "cheaper\n");
    await boros().seal(project, first, label);
    await boros().replant(project, first);
    writeFileSync(join(path, "scratch.txt"), "left by the run that settles it\n");
    await boros().shelve(project, first);
    dyingAfter('*"update-ref -d refs/boros/shelved/"*');
    await expect(boros().reopen(project, first)).rejects.toThrow(/failed in/);
    unwatch();

    // The folder answers for the stream by now. With no record there, the replanting would be done again.
    await boros().reopen(project, first);
    expect(readFileSync(join(path, "scratch.txt"), "utf8")).toBe("left by the run that settles it\n");
    expect(readFileSync(join(path, "notes.txt"), "utf8")).toBe("cheaper\n");
  });

  it("is not taken for one that ended and left nothing marked, which is not done again", async () => {
    await boros().prepare(project, first);
    writeFileSync(join(path, "notes.txt"), "cheaper\n");
    await boros().seal(project, first, label);
    await boros().replant(project, first);
    writeFileSync(join(path, "scratch.txt"), "left by the run that settles it\n");

    await boros().shelve(project, first);
    await boros().reopen(project, first);
    expect(readFileSync(join(path, "scratch.txt"), "utf8")).toBe("left by the run that settles it\n");
    expect(await boros().marksLeft(project, first)).toEqual([]);
  });
});

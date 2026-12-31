import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { StreamIdSchema } from "@boros/kernel";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GitWorkspaces } from "../../git-workspaces.ts";
import { git, gitOutput, gitOutputWithFilesAllowed } from "../../shared/git.ts";
import {
  commitAt,
  commitLikeARun,
  createRepository,
  subjectsOf,
  watchingGit,
  writtenIn,
} from "../../testing/index.ts";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const root = mkdtempSync(join(tmpdir(), "boros-put-work-on-trunk-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

type FilesToLeave = Readonly<Record<string, string | undefined>>;

const stream = StreamIdSchema.parse("stream-1");
const BRANCH = `refs/heads/boros/${stream}`;
const TRUNK = "refs/heads/main";
const MARKED = /^<<<<<<< [^\n]*\n12\n=======\n8\n>>>>>>> [^\n]*\n$/;
const FILES = { "README.md": "A shop.\n", "prices.txt": "10\n", "lock.yaml": "lock: 1\n" };

let cases = 0;
let folder: string;
let project: ProjectConfig;
let workspaces: GitWorkspaces;
let path: string;
let unwatch = () => {};
afterEach(() => unwatch());

function writeOrRemove(into: string, files: FilesToLeave): void {
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(into, name)), { recursive: true });
    if (content === undefined) rmSync(join(into, name));
    else writeFileSync(join(into, name), content);
  }
}

async function startWith(files: Record<string, string>, generated: readonly string[] = []): Promise<void> {
  folder = join(root, `case-${++cases}`);
  const repository = await createRepository(folder, files);
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository, generated });
  workspaces = new GitWorkspaces(join(folder, "workspaces"));
  path = (await workspaces.prepare(project, stream)).path;
}

async function sealStep(ask: number, files: FilesToLeave) {
  writeOrRemove(path, files);
  return workspaces.seal(project, stream, { ask, step: ask - 1, attempt: 1, title: `Do the step ${ask}` });
}

async function moveTrunk(files: FilesToLeave): Promise<string> {
  const seed = join(folder, "seed");
  writeOrRemove(seed, files);
  await commitLikeARun(seed, "Move the trunk");
  await gitOutputWithFilesAllowed(project.repository, ["fetch", "--quiet", seed, `main:${TRUNK}`]);
  return commitAt(project.repository, TRUNK);
}

function readFileOfStream(name: string): string {
  return readFileSync(join(path, name), "utf8");
}

function readRecordOfMarked(): string {
  return readFileSync(join(project.repository, "worktrees", stream, "boros-marked.json"), "utf8");
}

async function listLoose(): Promise<string[]> {
  const listed = await gitOutput(path, ["status", "--porcelain", "--untracked-files=all"]);
  return listed.split("\n").map((line) => line.trim());
}

describe("the work of a stream that is put on top of the trunk with what is loose in its folder", () => {
  beforeEach(() => startWith(FILES));

  it("keeps who made each commit and when, on its branch, with nothing staged and no name left of the move", async () => {
    await sealStep(1, { "model.txt": "a book\n" });
    await sealStep(2, { "endpoint.txt": "GET /books\n" });
    const before = await writtenIn(project.repository, `${TRUNK}..${BRANCH}`);
    writeOrRemove(path, { "README.md": "Books.\n", "run.sh": "echo\n", "lock.yaml": undefined });
    chmodSync(join(path, "run.sh"), 0o755);
    const trunk = await moveTrunk({ "prices.txt": "12\n" });
    await workspaces.putOnTrunk(project, stream);

    expect(await writtenIn(project.repository, `${TRUNK}..${BRANCH}`)).toEqual(before);
    expect(before).toHaveLength(2);
    expect(await commitAt(project.repository, `${BRANCH}~2`)).toBe(trunk);
    expect(await gitOutput(path, ["branch", "--show-current"])).toBe(`boros/${stream}`);
    expect(await listLoose()).toEqual(["M README.md", "D lock.yaml", "?? run.sh"]);
    expect(await gitOutput(path, ["diff", "--cached", "--name-only"])).toBe("");
    expect(statSync(join(path, "run.sh")).mode & 0o111).toBe(0o111);
    const names = await gitOutput(project.repository, ["for-each-ref", "--format=%(refname)"]);
    expect(names.split("\n")).toEqual([BRANCH, TRUNK]);
  });

  it("leaves a later step with what it changed alone, and the marks of an earlier one as they were", async () => {
    await sealStep(1, { "prices.txt": "8\n" });
    await sealStep(2, { "model.txt": "a book\n" });
    await moveTrunk({ "prices.txt": "12\n" });
    await workspaces.putOnTrunk(project, stream);

    const changed = ["diff-tree", "-r", "--no-commit-id", "--name-only"];
    expect(await gitOutput(project.repository, [...changed, BRANCH])).toBe("model.txt");
    expect(await gitOutput(project.repository, [...changed, `${BRANCH}~1`])).toBe("prices.txt");
    expect(readFileOfStream("prices.txt")).toMatch(MARKED);
    expect(await gitOutput(path, ["status", "--porcelain"])).toBe("");
    expect(readRecordOfMarked()).toBe('["prices.txt"]');
  });

  it("writes no file again that the move leaves as it was", async () => {
    await sealStep(1, { "model.txt": "a book\n" });
    const longAgo = new Date("2020-01-01T00:00:00Z");
    for (const name of ["README.md", "model.txt"]) utimesSync(join(path, name), longAgo, longAgo);
    await workspaces.reopen(project, stream);
    await gitOutput(path, ["update-index", "--refresh"]);
    await moveTrunk({ "prices.txt": "12\n" });
    await workspaces.putOnTrunk(project, stream);

    expect(statSync(join(path, "README.md")).mtime).toEqual(longAgo);
    expect(statSync(join(path, "model.txt")).mtime).toEqual(longAgo);
    expect(readFileOfStream("prices.txt")).toBe("12\n");
  });

  it("keeps what the stream wrote in a file that is not text, where git can put no marks", async () => {
    await sealStep(1, { "logo.bin": "a\0stream\n" });
    await moveTrunk({ "logo.bin": "a\0trunk\n" });
    await workspaces.putOnTrunk(project, stream);

    expect(readFileOfStream("logo.bin")).toBe("a\0stream\n");
  });

  it("holds what the stream wrote in a file that the trunk removed, and leaves out one that the stream removed", async () => {
    await sealStep(1, { "README.md": "Books.\n", "prices.txt": undefined });
    await moveTrunk({ "README.md": undefined, "prices.txt": "12\n" });
    await workspaces.putOnTrunk(project, stream);

    expect(readFileOfStream("README.md")).toBe("Books.\n");
    expect(await workspaces.marksLeft(project, stream)).toEqual([]);
  });

  it("leaves out a step that the trunk already holds, and goes on from there with no clash", async () => {
    await sealStep(1, { "prices.txt": "12\n" });
    await sealStep(2, { "prices.txt": "14\n" });
    await moveTrunk({ "prices.txt": "12\n" });
    await workspaces.putOnTrunk(project, stream);

    expect(await subjectsOf(project.repository, `${TRUNK}..${BRANCH}`)).toEqual(["Do the step 2"]);
    expect(readFileOfStream("prices.txt")).toBe("14\n");
    expect(await workspaces.marksLeft(project, stream)).toEqual([]);
  });

  it("compares a step with the one before it again once a later step undid the clash", async () => {
    await sealStep(1, { "prices.txt": "8\n" });
    await sealStep(2, { "prices.txt": "10\n", "README.md": "Books.\n" });
    await sealStep(3, { "README.md": "Maps.\n" });
    await moveTrunk({ "prices.txt": "12\n" });
    await workspaces.putOnTrunk(project, stream);

    expect(readFileOfStream("prices.txt")).toBe("12\n");
    expect(readFileOfStream("README.md")).toBe("Maps.\n");
    expect(await workspaces.marksLeft(project, stream)).toEqual([]);
  });

  it("folds a commit that a run made by itself into the step that is sealed next", async () => {
    const sealed = await sealStep(1, { "model.txt": "a book\n" });
    writeOrRemove(path, { "endpoint.txt": "GET /books\n" });
    await commitLikeARun(path, "By myself");
    await moveTrunk({ "prices.txt": "12\n" });
    await workspaces.putOnTrunk(project, stream);
    expect(await commitAt(project.repository, `${BRANCH}~1`)).not.toBe(sealed);
    await sealStep(2, { "notes.txt": "done\n" });

    const subjects = await subjectsOf(project.repository, `${TRUNK}..${BRANCH}`);
    expect(subjects).toEqual(["Do the step 2", "Do the step 1"]);
    expect(await workspaces.pathsChangedBySeal(project, stream, 2)).toEqual(["endpoint.txt", "notes.txt"]);
  });

  it("takes a new file away from where it was when the trunk moved the folder that it is in", async () => {
    await moveTrunk({ "docs/a.txt": "one\n", "docs/b.txt": "two\n" });
    await workspaces.putOnTrunk(project, stream);
    writeOrRemove(path, { "docs/new.txt": "written by a run\n" });
    const moved = { "guide/a.txt": "one\n", "guide/b.txt": "two\n" };
    await moveTrunk({ ...moved, "docs/a.txt": undefined, "docs/b.txt": undefined });
    await workspaces.putOnTrunk(project, stream);

    expect(await listLoose()).toEqual(["?? guide/new.txt"]);
    expect(readFileOfStream("guide/new.txt")).toBe("written by a run\n");
  });

  it("takes a folder that was left on the trunk, off the branch, for no work of the stream", async () => {
    await sealStep(1, { "model.txt": "a book\n" });
    const trunk = await moveTrunk({ "prices.txt": "12\n" });
    await gitOutput(path, ["checkout", "--quiet", "--detach", trunk]);
    await workspaces.putOnTrunk(project, stream);

    expect(await gitOutput(path, ["status", "--porcelain", "--branch"])).toBe(`## boros/${stream}`);
    expect(readFileOfStream("model.txt")).toBe("a book\n");
    expect(await subjectsOf(project.repository, `${TRUNK}..${BRANCH}`)).toEqual(["Do the step 1"]);
  });

  it("merges by the attributes of the trunk, and not by those that the folder holds", async () => {
    await sealStep(1, { "prices.txt": "8\n" });
    writeOrRemove(path, { ".gitattributes": "README.md merge=union\n", "README.md": "Books.\n" });
    await moveTrunk({
      ".gitattributes": "prices.txt merge=union\n",
      "prices.txt": "12\n",
      "README.md": "M\n",
    });
    await workspaces.putOnTrunk(project, stream);

    expect(readFileOfStream("prices.txt")).toBe("12\n8\n");
    const marked = (await workspaces.marksLeft(project, stream)).map((mark) => mark.path);
    expect([...new Set(marked)]).toEqual([".gitattributes", "README.md"]);
  });

  it("puts the commits on the trunk when the folder is gone, and gives the folder back", async () => {
    await sealStep(1, { "model.txt": "a book\n" });
    await moveTrunk({ "prices.txt": "12\n" });
    rmSync(path, { recursive: true });

    expect(await workspaces.putOnTrunk(project, stream)).toEqual({ stream, path });
    expect(readFileOfStream("model.txt")).toBe("a book\n");
    expect(readFileOfStream("prices.txt")).toBe("12\n");
    expect(await gitOutput(path, ["status", "--porcelain"])).toBe("");
  });

  it("fails and changes nothing when a run made a repository in the folder, or git cannot merge", async () => {
    const sealed = await sealStep(1, { "model.txt": "a book\n" });
    writeOrRemove(path, { "notes.txt": "left by a run\n" });
    await moveTrunk({ "prices.txt": "12\n" });
    const asked = '*"merge-tree "*) echo "fatal: no room left" >&2; exit 128 ;;';
    unwatch = watchingGit(join(folder, "watching"), { before: `case "$*" in ${asked} esac` });
    const failed = `The commit ${sealed} could not be put on the trunk. Git said: fatal: no room left`;
    await expect(workspaces.putOnTrunk(project, stream)).rejects.toThrow(new Error(failed));
    unwatch();
    await gitOutput(path, ["init", "--quiet", join(path, "inner")]);
    await expect(workspaces.putOnTrunk(project, stream)).rejects.toThrow(/made a repository/);

    expect(await commitAt(project.repository, BRANCH)).toBe(sealed);
    expect(readFileOfStream("prices.txt")).toBe("10\n");
    expect(readdirSync(path)).toContain("inner");
    expect(readFileOfStream("notes.txt")).toBe("left by a run\n");
  });
});

describe("a file that a program makes, when work is put on top of the trunk with what is loose", () => {
  it("is gone when the trunk removed it, and is the trunk's, with its kind, when the stream removed it", async () => {
    await startWith({ "-lock.yaml": "lock: 1\n", "made.sh": "echo 1\n" }, ["-lock.yaml", "made.sh"]);
    await sealStep(1, { "-lock.yaml": "lock: 3\n", "model.txt": "a book\n" });
    writeOrRemove(path, { "made.sh": undefined, "-lock.yaml": "lock: 4\n" });
    chmodSync(join(folder, "seed", "made.sh"), 0o755);
    await moveTrunk({ "-lock.yaml": undefined, "made.sh": "echo 2\n" });
    await workspaces.putOnTrunk(project, stream);

    expect(existsSync(join(path, "-lock.yaml"))).toBe(false);
    expect(readRecordOfMarked()).toBe("[]");
    expect(readFileOfStream("made.sh")).toBe("echo 2\n");
    expect(statSync(join(path, "made.sh")).mode & 0o111).toBe(0o111);
    expect(await gitOutput(path, ["status", "--porcelain"])).toBe("");
    expect(await workspaces.marksLeft(project, stream)).toEqual([]);
    expect((await git(project.repository, ["cat-file", "-e", `${BRANCH}:-lock.yaml`])).ok).toBe(false);
  });
});

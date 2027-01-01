import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { type CommitId, CommitIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { GitWorkspaces } from "../git-workspaces.ts";
import { gitOutput } from "../shared/git.ts";
import { commitAt, createRepository, fileAt, watchingGit } from "../testing/index.ts";

const root = mkdtempSync(join(tmpdir(), "boros-rebased-onto-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const first = StreamIdSchema.parse("stream-1");
const second = StreamIdSchema.parse("stream-2");
const BRANCH = `refs/heads/boros/${second}`;
const TRUNK = "refs/heads/main";
const SOMEONE_ELSE = { GIT_COMMITTER_NAME: "Someone else", GIT_COMMITTER_EMAIL: "else@example.com" };

let cases = 0;
let folder: string;
let project: ProjectConfig;
let workspaces: GitWorkspaces;
let unwatch = () => {};

beforeEach(async () => {
  folder = join(root, `case-${++cases}`);
  const files = {
    "README.md": "A shop.\n",
    "prices.txt": "10\n",
    ".gitattributes": "prices.txt merge=union\n",
  };
  const repository = await createRepository(folder, files);
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
  workspaces = new GitWorkspaces(join(folder, "workspaces"));
});

afterEach(() => {
  unwatch();
  unwatch = () => {};
});

type FilesOfStep = Readonly<Record<string, string | undefined>>;

async function sealStep(stream: typeof first, files: FilesOfStep, step = 0): Promise<CommitId> {
  const { path } = await workspaces.reopen(project, stream);
  for (const [name, text] of Object.entries(files)) {
    if (text === undefined) rmSync(join(path, name));
    else writeFileSync(join(path, name), text);
  }
  return workspaces.seal(project, stream, { ask: step + 1, step, attempt: 1, title: `Do the step ${step}` });
}

async function enterTrunkFirst(files: FilesOfStep): Promise<CommitId> {
  const commit = await sealStep(first, files);
  expect(await workspaces.integrate(project, first, commit)).toEqual({ kind: "merged", commit });
  return commit;
}

async function rebaseByBoros() {
  await sealStep(second, { "endpoint.txt": "GET /books\n" });
  const verified = await sealStep(second, { "notes.txt": "one\n" }, 1);
  const trunk = await enterTrunkFirst({ "model.txt": "a book\n" });
  const outcome = await workspaces.integrate(project, second, verified);
  expect(outcome).toStrictEqual({
    kind: "rebased",
    head: await commitAt(project.repository, BRANCH),
    onto: trunk,
  });
  return { verified, trunk, head: await workspaces.streamHead(project, second) };
}

const git = (args: readonly string[], more: Readonly<Record<string, string>> = {}) =>
  gitOutput(project.repository, args, undefined, more);

async function moveBranchTo(commit: string): Promise<string> {
  await git(["update-ref", BRANCH, commit]);
  return commit;
}

const commitTree = (source: string, parents: readonly string[], message: string) =>
  git(["commit-tree", `${source}^{tree}`, ...parents.flatMap((parent) => ["-p", parent]), "-m", message]);

describe("a stream that boros puts on top of the trunk while the link of its workspace goes away", () => {
  it("is on the trunk commit that boros says", async () => {
    const verified = await sealStep(second, { "endpoint.txt": "GET /books\n" });
    const trunk = await enterTrunkFirst({ "model.txt": "a book\n" });
    const { path } = await workspaces.locate(project, second);
    unwatch = watchingGit(join(folder, "watching"), {
      before: 'case "$*" in *"merge-base --octopus "*) rm .git ;; esac',
    });
    const outcome = await workspaces.integrate(project, second, verified);

    expect(readdirSync(path)).not.toContain(".git");
    const head = await commitAt(project.repository, BRANCH);
    expect(outcome).toStrictEqual({ kind: "rebased", head, onto: trunk });
  });
});

describe("a stream that boros put on top of the trunk, moved since by a git that is not of boros", () => {
  it("is on no trunk commit that boros says, once a commit that changes no file was added", async () => {
    const { verified, head } = await rebaseByBoros();
    const added = await moveBranchTo(await commitTree(head, [head], "Change nothing"));

    expect(await workspaces.integrate(project, second, verified)).toStrictEqual({
      kind: "rebased",
      head: added,
    });
  });

  it("is on none once a commit with the same files and another message took the place of the last one", async () => {
    const { verified, head } = await rebaseByBoros();
    const parent = await commitAt(project.repository, `${head}~1`);
    const replaced = await moveBranchTo(await commitTree(head, [parent], "Say something else"));

    expect(await workspaces.integrate(project, second, verified)).toStrictEqual({
      kind: "rebased",
      head: replaced,
    });
  });

  it("is on none once a commit of the rebase was taken out", async () => {
    const { verified, head } = await rebaseByBoros();
    const shorter = await moveBranchTo(await commitAt(project.repository, `${head}~1`));

    expect(await workspaces.integrate(project, second, verified)).toStrictEqual({
      kind: "rebased",
      head: shorter,
    });
  });

  it("is on the one that boros put it on when the branch was moved away and back", async () => {
    const { verified, trunk, head } = await rebaseByBoros();
    await moveBranchTo(await commitTree(head, [head], "Change nothing"));
    await moveBranchTo(head);

    expect(await workspaces.integrate(project, second, verified)).toStrictEqual({
      kind: "rebased",
      head,
      onto: trunk,
    });
  });
});

describe("a stream that boros did not put where it is", () => {
  it("is on no trunk commit that boros says when another git rebased it", async () => {
    const verified = await sealStep(second, { "endpoint.txt": "GET /books\n" });
    await enterTrunkFirst({ "model.txt": "a book\n" });
    const { path } = await workspaces.locate(project, second);
    await gitOutput(path, ["rebase", "--quiet", "main"], undefined, SOMEONE_ELSE);
    const head = await commitAt(project.repository, BRANCH);
    expect(head).not.toBe(verified);

    expect(await workspaces.integrate(project, second, verified)).toStrictEqual({ kind: "rebased", head });
  });

  it("is on none when its branch is at a commit that shares nothing with the trunk", async () => {
    const verified = await sealStep(second, { "endpoint.txt": "GET /books\n" });
    const orphan = await moveBranchTo(await commitTree(verified, [], "Start again"));

    expect(await workspaces.integrate(project, second, verified)).toStrictEqual({
      kind: "rebased",
      head: orphan,
    });
  });

  it("is on none when the verified commit shares nothing with the trunk either", async () => {
    const sealed = await sealStep(second, { "endpoint.txt": "GET /books\n" });
    const orphan = CommitIdSchema.parse(await commitTree(sealed, [], "Start again"));
    const added = await moveBranchTo(await commitTree(orphan, [orphan], "Go on from there"));

    expect(await workspaces.integrate(project, second, orphan)).toStrictEqual({
      kind: "rebased",
      head: added,
    });
  });

  it("is on none when the verified work clashes with the trunk commit that its branch was put on", async () => {
    const verified = await sealStep(second, { "README.md": "A shop of books.\n" });
    const trunk = await enterTrunkFirst({ "README.md": "A shop, with maps.\n" });
    const elsewhere = await moveBranchTo(await commitTree(verified, [trunk], "Take the trunk over"));

    expect(await workspaces.integrate(project, second, verified)).toStrictEqual({
      kind: "rebased",
      head: elsewhere,
    });
  });
});

describe("the trunk commit under a rebase by boros", () => {
  it("is said for a rebase that merged by attributes that the trunk no longer has", async () => {
    const verified = await sealStep(second, { "prices.txt": "8\n" });
    const trunk = await enterTrunkFirst({ "prices.txt": "12\n", ".gitattributes": undefined });

    const outcome = await workspaces.integrate(project, second, verified);
    const head = await commitAt(project.repository, BRANCH);
    expect(await fileAt(project.repository, head, "prices.txt")).toBe("12\n8");
    expect(outcome).toStrictEqual({ kind: "rebased", head, onto: trunk });
    expect(await workspaces.integrate(project, second, verified)).toStrictEqual(outcome);
  });

  it("is the new head itself when the trunk already holds all of the work", async () => {
    const verified = await sealStep(second, { "model.txt": "a book\n" });
    const trunk = await enterTrunkFirst({ "model.txt": "a book\n" });

    expect(await workspaces.integrate(project, second, verified)).toStrictEqual({
      kind: "rebased",
      head: trunk,
      onto: trunk,
    });
  });

  it("is not said for a branch that another git moved while boros rebased it", async () => {
    const verified = await sealStep(second, { "endpoint.txt": "GET /books\n" });
    const later = await sealStep(second, { "notes.txt": "one\n" }, 1);
    await moveBranchTo(verified);
    const trunk = await enterTrunkFirst({ "model.txt": "a book\n" });
    const once = join(folder, "moved-once");
    const move = `[ -e '${once}' ] || { touch '${once}'; "$REAL_GIT" update-ref ${BRANCH} ${later} ${verified}; }`;
    unwatch = watchingGit(join(folder, "watching"), {
      before: `case "$*" in *"update-ref ${BRANCH} "*) ${move} ;; esac`,
    });

    const outcome = await workspaces.integrate(project, second, verified);
    const head = await commitAt(project.repository, BRANCH);
    expect(await commitAt(project.repository, `${head}~2`)).toBe(trunk);
    expect(outcome).toStrictEqual({ kind: "rebased", head });
  });

  it("is worked out with nothing left behind, and leaves the branch, the trunk and the folder as they were", async () => {
    const { verified, trunk, head } = await rebaseByBoros();
    const temporary = join(folder, "temporary");
    const before = process.env["TMPDIR"];
    const { path } = await workspaces.locate(project, second);
    process.env["TMPDIR"] = mkdtempSync(`${temporary}-`);
    try {
      await workspaces.integrate(project, second, verified);
      expect(readdirSync(process.env["TMPDIR"])).toEqual([]);
    } finally {
      if (before === undefined) delete process.env["TMPDIR"];
      else process.env["TMPDIR"] = before;
    }
    expect(await commitAt(project.repository, BRANCH)).toBe(head);
    expect(await commitAt(project.repository, TRUNK)).toBe(trunk);
    expect(await gitOutput(path, ["status", "--porcelain", "--branch"])).toBe(`## boros/${second}`);
  });
});

describe("the commit that the branch of a stream is at", () => {
  it("is read from the repository: neither a folder left elsewhere nor a tag of that name changes it", async () => {
    const sealed = await sealStep(second, { "endpoint.txt": "GET /books\n" });
    const { path } = await workspaces.locate(project, second);
    await gitOutput(path, ["checkout", "--quiet", "--detach", TRUNK]);
    await git(["tag", `boros/${second}`, TRUNK]);

    expect(await workspaces.streamHead(project, second)).toBe(sealed);
    expect(await gitOutput(path, ["rev-parse", "HEAD"])).toBe(await commitAt(project.repository, TRUNK));
    await moveBranchTo(await commitAt(project.repository, TRUNK));
    expect(await workspaces.streamHead(project, second)).toBe(await commitAt(project.repository, TRUNK));
  });
});

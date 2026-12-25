import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { git, gitOutput } from "./git.ts";
import { GitWorkspaces } from "./git-workspaces.ts";
import { release } from "./release.ts";
import { commitAt, createRepository, fileAt } from "./testing/index.ts";

const root = mkdtempSync(join(tmpdir(), "boros-release-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const first = StreamIdSchema.parse("stream-1");
const second = StreamIdSchema.parse("stream-2");
const label = { ask: 1, step: 0, attempt: 1, title: "Add a file" };
const round = EffectIdSchema.parse("round-1");

let cases = 0;
let project: ProjectConfig;
let workspaces: GitWorkspaces;
let folder: string;

beforeEach(async () => {
  folder = join(root, `case-${++cases}`);
  const repository = await createRepository(folder, { "README.md": "A shop.\n" });
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
  workspaces = new GitWorkspaces(join(folder, "workspaces"));
});

async function work(stream: typeof first, file: string) {
  const { path } = await workspaces.prepare(project, stream);
  writeFileSync(join(path, file), "a book\n");
  return workspaces.seal(project, stream, label);
}

/** A round of gates reads the work of a stream: its candidate is taken, and the files of it are copied. */
async function judged(stream: typeof first): Promise<void> {
  const { commit } = await workspaces.candidate(project, stream, round);
  await workspaces.export(project, stream, commit);
}

/** Whether a repository has something under a name. */
async function holds(name: string): Promise<boolean> {
  return (await git(project.repository, ["rev-parse", "--verify", "--quiet", name])).ok;
}

/**
 * What a stream still has on the machine: its folder, the copy and the patch for its gates, the
 * candidate that the repository keeps of it, its branch, its entry in the repository.
 */
async function leftOf(stream: typeof first) {
  const path = join(folder, "workspaces", stream);
  const listed = await gitOutput(project.repository, ["worktree", "list", "--porcelain"]);
  return {
    workspace: existsSync(path),
    exported: existsSync(join(folder, "workspaces", ".exports", stream)),
    patch: existsSync(join(folder, "workspaces", ".exports", `${stream}.patch`)),
    candidate: await holds(`refs/boros/candidate/boros/${stream}`),
    branch: await holds(`refs/heads/boros/${stream}`),
    registered: listed.includes(`workspaces/${stream}\n`),
  };
}

const NOTHING = {
  workspace: false,
  exported: false,
  patch: false,
  candidate: false,
  branch: false,
  registered: false,
};
const EVERYTHING = {
  workspace: true,
  exported: true,
  patch: true,
  candidate: true,
  branch: true,
  registered: true,
};

describe("a stream that reaches the trunk", () => {
  it("gives back its workspace, the copy and the patch that its gates read, its candidate and its branch", async () => {
    const sealed = await work(first, "model.txt");
    await judged(first);
    expect(await leftOf(first)).toEqual(EVERYTHING);

    expect(await workspaces.integrate(project, first, sealed)).toEqual({ kind: "merged", commit: sealed });
    expect(await leftOf(first)).toEqual(NOTHING);
    expect(await commitAt(project.repository, "main")).toBe(sealed);
    expect(await fileAt(project.repository, "main", "model.txt")).toBe("a book");
  });

  it("is said to be there when the order is given again, with nothing left to work in", async () => {
    const sealed = await work(first, "model.txt");
    await workspaces.integrate(project, first, sealed);

    expect(await workspaces.integrate(project, first, sealed)).toEqual({ kind: "merged", commit: sealed });
    expect(await leftOf(first)).toEqual(NOTHING);
    expect(await commitAt(project.repository, "main")).toBe(sealed);
  });

  it("gives back the mark of a seal that left no commit, when its last step changed nothing", async () => {
    const mark = "refs/boros/sealed/boros/stream-1";
    const sealed = await work(first, "model.txt");
    expect(await workspaces.seal(project, first, { ...label, ask: 2, step: 1 })).toBe(sealed);
    expect(await holds(mark)).toBe(true);

    expect(await workspaces.integrate(project, first, sealed)).toEqual({ kind: "merged", commit: sealed });
    expect(await holds(mark)).toBe(false);
    expect(await leftOf(first)).toEqual(NOTHING);
  });

  it("gives back what a boros left behind when it died right after it moved the trunk", async () => {
    const sealed = await work(first, "model.txt");
    await judged(first);
    // The trunk was moved, and nothing else was done.
    await gitOutput(project.repository, ["update-ref", "refs/heads/main", sealed]);

    expect(await workspaces.integrate(project, first, sealed)).toEqual({ kind: "merged", commit: sealed });
    expect(await leftOf(first)).toEqual(NOTHING);
  });

  it("gives back what a boros left behind when it died right after it removed the folder of the workspace", async () => {
    const sealed = await work(first, "model.txt");
    await judged(first);
    await gitOutput(project.repository, ["update-ref", "refs/heads/main", sealed]);
    rmSync(join(folder, "workspaces", first), { recursive: true, force: true });
    expect((await leftOf(first)).registered).toBe(true);

    expect(await workspaces.integrate(project, first, sealed)).toEqual({ kind: "merged", commit: sealed });
    expect(await leftOf(first)).toEqual(NOTHING);
  });

  it("leaves the record of another stream whose folder is away at that moment, and its work in no commit", async () => {
    const sealed = await work(first, "model.txt");
    const { path } = await workspaces.prepare(project, second);
    writeFileSync(join(path, "notes.txt"), "left by a run\n");
    renameSync(path, join(folder, "away"));

    expect(await workspaces.integrate(project, first, sealed)).toEqual({ kind: "merged", commit: sealed });
    expect((await leftOf(second)).registered).toBe(true);
    renameSync(join(folder, "away"), path);
    expect(await workspaces.reopen(project, second)).toEqual({ stream: second, path });
    expect(readFileSync(join(path, "notes.txt"), "utf8")).toBe("left by a run\n");
  });

  it("leaves another stream as it is: the one that was only put on top of the trunk keeps everything", async () => {
    const model = await work(first, "model.txt");
    const endpoint = await work(second, "endpoint.txt");
    await judged(second);
    await workspaces.integrate(project, first, model);

    expect(await workspaces.integrate(project, second, endpoint)).toMatchObject({ kind: "rebased" });
    expect(await leftOf(second)).toEqual(EVERYTHING);
    expect(await leftOf(first)).toEqual(NOTHING);
  });
});

describe("a stream that is not in the trunk and has no workspace", () => {
  it("is not said to have merged: its workspace is missing, and the trunk stays where it was", async () => {
    const sealed = await work(first, "model.txt");
    const trunk = await commitAt(project.repository, "main");
    rmSync(join(folder, "workspaces", first), { recursive: true, force: true });

    await expect(workspaces.integrate(project, first, sealed)).rejects.toThrow(
      "The workspace of the stream stream-1 is missing.",
    );
    expect(await commitAt(project.repository, "main")).toBe(trunk);
    // The branch still holds the work, so the workspace can be made again from it.
    expect((await leftOf(first)).branch).toBe(true);
  });
});

describe("what a stream gives back", () => {
  it("holds the shelf of its workspace too, if one is still named: none outlives a stream that is in the trunk", async () => {
    const shelf = "refs/boros/shelved/boros/stream-1";
    const sealed = await work(first, "model.txt");
    await gitOutput(project.repository, ["update-ref", shelf, sealed]);
    expect(await holds(shelf)).toBe(true);

    await release(project.repository, {
      workspace: join(folder, "workspaces", first),
      exported: join(folder, "workspaces", ".exports", first),
      patch: join(folder, "workspaces", ".exports", `${first}.patch`),
      branch: `boros/${first}`,
    });
    expect(await holds(shelf)).toBe(false);
    expect(await leftOf(first)).toEqual(NOTHING);
  });
});

import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { GitWorkspaces } from "../../git-workspaces.ts";
import { git, gitOutput } from "../../shared/git.ts";
import {
  commitAt,
  commitLikeARun,
  createRepository,
  fileAt,
  messageAt,
  subjectsOf,
} from "../../testing/index.ts";

const root = mkdtempSync(join(tmpdir(), "boros-git-seal-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const first = StreamIdSchema.parse("stream-1");
const label = { ask: 1, step: 0, attempt: 1, title: "Add the book model" };

let cases = 0;
let project: ProjectConfig;
let workspaces: GitWorkspaces;

beforeEach(async () => {
  const folder = join(root, `case-${++cases}`);
  const repository = await createRepository(folder, { "README.md": "A shop.\n", "prices.txt": "10\n" });
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
  workspaces = new GitWorkspaces(join(folder, "workspaces"));
});

/** Prepares the workspace of a stream, writes a file in it and seals the step. */
async function work(stream: typeof first, file: string, content: string, title = label.title) {
  const { path } = await workspaces.prepare(project, stream);
  writeFileSync(join(path, file), content);
  return workspaces.seal(project, stream, { ...label, title });
}

describe("sealing a step", () => {
  it("commits what the run changed, under the title of the step, and names the run", async () => {
    const commit = await work(first, "model.txt", "a book");
    const { path } = await workspaces.locate(project, first);
    expect(await gitOutput(path, ["log", "-1", "--format=%B"])).toBe(
      "Add the book model\n\nBoros-Run: stream-1 step 0 attempt 1 ask 1",
    );
    expect(await gitOutput(path, ["rev-parse", "HEAD"])).toBe(commit);
  });

  it("says who did the work, on a line of its own, when that is known", async () => {
    const { path } = await workspaces.prepare(project, first);
    writeFileSync(join(path, "model.txt"), "a book");
    await workspaces.seal(project, first, {
      ...label,
      madeBy: "claude/claude-sonnet-5-5\nSigned-off-by: nobody",
    });
    expect(await gitOutput(path, ["log", "-1", "--format=%B"])).toBe(
      "Add the book model\n\nBoros-Run: stream-1 step 0 attempt 1 ask 1\nBoros-Model: claude/claude-sonnet-5-5 Signed-off-by: nobody",
    );
    // Sealed again, as after a crash, it is still one commit.
    await workspaces.seal(project, first, { ...label, madeBy: "claude/claude-sonnet-5-5" });
    expect(await subjectsOf(project.repository, "boros/stream-1")).toHaveLength(2);
  });

  it("commits once when it is repeated", async () => {
    const once = await work(first, "model.txt", "a book");
    const again = await workspaces.seal(project, first, label);
    expect(again).toBe(once);
    expect(await subjectsOf(project.repository, "boros/stream-1")).toEqual([
      "Add the book model",
      "Start the project",
    ]);
  });

  it("answers the commit the branch is at when the run changed nothing", async () => {
    await workspaces.prepare(project, first);
    const commit = await workspaces.seal(project, first, label);
    expect(commit).toBe(await commitAt(project.repository, "main"));
  });

  it("commits the fix when the same step and attempt are sealed for another ask, as after a review", async () => {
    const first_ = await work(first, "model.txt", "a book\n");
    const { path } = await workspaces.locate(project, first);
    writeFileSync(join(path, "model.txt"), "a book, fixed after the review\n");

    const second_ = await workspaces.seal(project, first, { ...label, ask: 7 });
    expect(second_).not.toBe(first_);
    // The step is still one commit: the fix went into it, not on top of it.
    expect(await subjectsOf(project.repository, "boros/stream-1")).toEqual([
      "Add the book model",
      "Start the project",
    ]);
    expect(await fileAt(project.repository, "boros/stream-1", "model.txt")).toBe(
      "a book, fixed after the review",
    );
    expect(await gitOutput(path, ["status", "--porcelain"])).toBe("");
    expect(await messageAt(project.repository, "boros/stream-1")).toContain("step 0 attempt 1 ask 7");
  });
});

describe("a stream whose name was used before", () => {
  it("has its step put on the newest commit of the trunk, not on the commit that entered under that name", async () => {
    const second = StreamIdSchema.parse("stream-2");
    const entered = await work(first, "model.txt", "a book\n", "Add the model");
    expect(await workspaces.integrate(project, first, entered)).toEqual({ kind: "merged", commit: entered });
    const newest = await work(second, "endpoint.txt", "GET /books\n", "Add the endpoint");
    expect(await workspaces.integrate(project, second, newest)).toEqual({ kind: "merged", commit: newest });
    expect(await commitAt(project.repository, `${newest}^`)).toBe(entered);

    const { path } = await workspaces.prepare(project, first);
    expect(await commitAt(path, "HEAD")).toBe(newest);
    writeFileSync(join(path, "shelf.txt"), "a shelf\n");
    const sealed = await workspaces.seal(project, first, {
      ...label,
      ask: 2,
      step: 1,
      title: "Add the shelf",
    });

    expect(await commitAt(project.repository, `${sealed}^`)).toBe(newest);
  });
});

describe("what the run told git to commit and the project ignores", () => {
  it("is left out of the commit of the step, since no gate is shown such a file, and stays in the workspace", async () => {
    const { path } = await workspaces.prepare(project, first);
    writeFileSync(join(path, ".gitignore"), "*.log\n");
    writeFileSync(join(path, "debug.log"), "noise\n");
    await gitOutput(path, ["add", "--force", "debug.log"]);

    const sealed = await workspaces.seal(project, first, label);

    expect(await gitOutput(project.repository, ["ls-tree", "-r", "--name-only", sealed])).toBe(
      ".gitignore\nREADME.md\nprices.txt",
    );
    expect(existsSync(join(path, "debug.log"))).toBe(true);
    expect(await gitOutput(path, ["status", "--porcelain"])).toBe("");
  });
});

describe("a run that committed its work by itself", () => {
  it("has its commit folded into the one commit of the step, which boros makes", async () => {
    const { path } = await workspaces.prepare(project, first);
    writeFileSync(join(path, "model.txt"), "a book\n");
    await commitLikeARun(path, "I committed this myself");
    writeFileSync(join(path, "loose.txt"), "and left this uncommitted\n");

    const sealed = await workspaces.seal(project, first, label);

    expect(await subjectsOf(project.repository, "boros/stream-1")).toEqual([
      "Add the book model",
      "Start the project",
    ]);
    expect(await gitOutput(project.repository, ["log", "-1", "--format=%an", "boros/stream-1"])).toBe(
      "boros",
    );
    expect(await messageAt(project.repository, "boros/stream-1")).toBe(
      "Add the book model\n\nBoros-Run: stream-1 step 0 attempt 1 ask 1",
    );
    expect(await fileAt(project.repository, "boros/stream-1", "model.txt")).toBe("a book");
    expect(await fileAt(project.repository, "boros/stream-1", "loose.txt")).toBe("and left this uncommitted");
    expect(await workspaces.seal(project, first, label)).toBe(sealed);
  });

  it("keeps the steps that boros sealed before, and folds only what came after the last of them", async () => {
    await work(first, "model.txt", "a book\n", "Add the model");
    const { path } = await workspaces.locate(project, first);
    writeFileSync(join(path, "endpoint.txt"), "GET /books\n");
    await commitLikeARun(path, "first commit of the run");
    writeFileSync(join(path, "endpoint.txt"), "GET /books\nGET /books/:id\n");
    await commitLikeARun(path, "second commit of the run");

    await workspaces.seal(project, first, { ask: 2, step: 1, attempt: 1, title: "Add the endpoint" });

    expect(await subjectsOf(project.repository, "boros/stream-1")).toEqual([
      "Add the endpoint",
      "Add the model",
      "Start the project",
    ]);
    expect(await fileAt(project.repository, "boros/stream-1", "endpoint.txt")).toBe(
      "GET /books\nGET /books/:id",
    );
  });

  it("ends where the step began, with no commit, when its commits add up to no change", async () => {
    const { path } = await workspaces.prepare(project, first);
    writeFileSync(join(path, "model.txt"), "a book\n");
    await commitLikeARun(path, "I added this");
    rmSync(join(path, "model.txt"));
    await commitLikeARun(path, "and took it away again");

    const sealed = await workspaces.seal(project, first, label);

    expect(sealed).toBe(await commitAt(project.repository, "main"));
    expect(await commitAt(project.repository, "boros/stream-1")).toBe(sealed);
    expect(await gitOutput(path, ["status", "--porcelain"])).toBe("");
  });

  it("is sealed and taken into the trunk like any other, as the one commit of boros", async () => {
    const { path } = await workspaces.prepare(project, first);
    writeFileSync(join(path, "model.txt"), "a book\n");
    await commitLikeARun(path, "I committed this myself");

    const sealed = await workspaces.seal(project, first, label);
    expect(await workspaces.changes(project, first, sealed)).toEqual({
      paths: ["model.txt"],
      lines: 1,
      tookFrom: [],
    });
    expect(await workspaces.integrate(project, first, sealed)).toEqual({ kind: "merged", commit: sealed });
    expect(await subjectsOf(project.repository, "main")).toEqual(["Add the book model", "Start the project"]);
  });
});

const MARK = "refs/boros/sealed/boros/stream-1";

/** Whether the repository keeps the mark of a seal that left no commit. */
async function marked(): Promise<boolean> {
  return (await git(project.repository, ["rev-parse", "--verify", "--quiet", MARK])).ok;
}

describe("a step that changed nothing", () => {
  it("is sealed once: asked again, it commits nothing of what was written since, however often", async () => {
    const { path } = await workspaces.prepare(project, first);
    const sealed = await workspaces.seal(project, first, label);

    for (const late of ["late.txt", "later.txt"]) {
      writeFileSync(join(path, late), "written after the seal\n");
      expect(await workspaces.seal(project, first, label)).toBe(sealed);
      expect(await commitAt(project.repository, "boros/stream-1")).toBe(sealed);
      expect(existsSync(join(path, late))).toBe(false);
    }
  });

  it("leaves a mark beside its branch: a commit of no branch, on the commit where the step ended, that names the seal", async () => {
    await workspaces.prepare(project, first);
    const sealed = await workspaces.seal(project, first, label);
    const treeOf = (commit: string) => gitOutput(project.repository, ["rev-parse", `${commit}^{tree}`]);

    expect(await commitAt(project.repository, `${MARK}^`)).toBe(sealed);
    expect(await treeOf(MARK)).toBe(await treeOf(sealed));
    expect(await messageAt(project.repository, MARK)).toBe(
      "Add the book model\n\nBoros-Run: stream-1 step 0 attempt 1 ask 1",
    );
    expect(await subjectsOf(project.repository, "boros/stream-1")).toEqual(["Start the project"]);
  });

  it("does not answer for the step after it: one that has work is committed, and the mark is forgotten", async () => {
    const { path } = await workspaces.prepare(project, first);
    const before = await workspaces.seal(project, first, label);
    writeFileSync(join(path, "model.txt"), "a book\n");
    const next = await workspaces.seal(project, first, { ...label, ask: 2, step: 1 });

    expect(next).not.toBe(before);
    expect(await fileAt(project.repository, next, "model.txt")).toBe("a book");
    expect(await marked()).toBe(false);
  });

  it("does not answer for the step after it that changed nothing either: the mark is the one of that step then", async () => {
    await workspaces.prepare(project, first);
    const sealed = await workspaces.seal(project, first, label);

    expect(await workspaces.seal(project, first, { ...label, ask: 2, step: 1 })).toBe(sealed);
    expect(await messageAt(project.repository, MARK)).toBe(
      "Add the book model\n\nBoros-Run: stream-1 step 1 attempt 1 ask 2",
    );
  });

  it("is told by the mark of its own branch, whatever the repository keeps of another stream", async () => {
    const other = StreamIdSchema.parse("stream-2");
    const sealed = await work(first, "model.txt", "a book\n");
    // The candidate of the other stream stands on the trunk, which is not where this branch is.
    await workspaces.prepare(project, other);
    await workspaces.candidate(project, other, EffectIdSchema.parse("round-1"));
    const later = { ...label, ask: 2, step: 1 };
    expect(await workspaces.seal(project, first, later)).toBe(sealed);

    const { path } = await workspaces.locate(project, first);
    writeFileSync(join(path, "late.txt"), "written after the seal\n");
    expect(await workspaces.seal(project, first, later)).toBe(sealed);
    expect(existsSync(join(path, "late.txt"))).toBe(false);
  });

  it("is told by its mark only while the branch is where the step ended: what was committed since is sealed as any work", async () => {
    const { path } = await workspaces.prepare(project, first);
    await workspaces.seal(project, first, label);
    writeFileSync(join(path, "model.txt"), "a book\n");
    await commitLikeARun(path, "I committed this myself");

    const sealed = await workspaces.seal(project, first, label);
    expect(await commitAt(project.repository, "boros/stream-1")).toBe(sealed);
    expect(await subjectsOf(project.repository, "boros/stream-1")).toEqual([
      "Add the book model",
      "Start the project",
    ]);
    expect(await marked()).toBe(false);
  });
});

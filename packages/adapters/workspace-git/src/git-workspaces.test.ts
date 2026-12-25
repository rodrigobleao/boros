import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { StreamIdSchema } from "@boros/kernel";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { gitOutput } from "./git.ts";
import { GitWorkspaces } from "./git-workspaces.ts";
import { commitAt, createRepository, fileAt, subjectsOf } from "./testing/index.ts";

const root = mkdtempSync(join(tmpdir(), "boros-git-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const first = StreamIdSchema.parse("stream-1");
const second = StreamIdSchema.parse("stream-2");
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

describe("a workspace", () => {
  it("is a checkout of the trunk on a branch of the stream", async () => {
    const { path } = await workspaces.prepare(project, first);
    expect(readFileSync(join(path, "README.md"), "utf8")).toBe("A shop.\n");
    expect(await gitOutput(path, ["branch", "--show-current"])).toBe("boros/stream-1");
  });

  it("is clean again after it is prepared a second time, and keeps what was committed", async () => {
    await work(first, "model.txt", "a book");
    const { path } = await workspaces.prepare(project, first);
    writeFileSync(join(path, "half-done.txt"), "left by a dead run");
    writeFileSync(join(path, "README.md"), "changed and never committed");

    await workspaces.prepare(project, first);
    expect(existsSync(join(path, "half-done.txt"))).toBe(false);
    expect(readFileSync(join(path, "README.md"), "utf8")).toBe("A shop.\n");
    expect(readFileSync(join(path, "model.txt"), "utf8")).toBe("a book");
  });

  it("is created again on its branch when its folder was lost", async () => {
    const sealed = await work(first, "model.txt", "a book");
    rmSync(join(root, `case-${cases}`, "workspaces"), { recursive: true, force: true });

    const { path } = await workspaces.prepare(project, first);
    expect(await gitOutput(path, ["rev-parse", "HEAD"])).toBe(sealed);
  });

  it("is created again when its folder was left half created, and that empty folder is moved aside like any other", async () => {
    const workspacesDir = join(root, `case-${cases}`, "workspaces");
    mkdirSync(join(workspacesDir, "stream-1"), { recursive: true });
    const { path } = await workspaces.prepare(project, first);
    expect(readFileSync(join(path, "README.md"), "utf8")).toBe("A shop.\n");
    const aside = readdirSync(workspacesDir).filter((name) => name.startsWith(".moved-aside-stream-1-"));
    expect(aside).toHaveLength(1);
    expect(readdirSync(join(workspacesDir, aside[0] ?? ""))).toEqual([]);
  });

  it("is not blocked by a lock that a dead process left behind", async () => {
    const { path } = await workspaces.prepare(project, first);
    const gitDir = await gitOutput(path, ["rev-parse", "--absolute-git-dir"]);
    writeFileSync(join(gitDir, "index.lock"), "");
    writeFileSync(join(project.repository, "refs", "heads", "main.lock"), "");
    writeFileSync(join(path, "model.txt"), "a book");

    // The boros that takes the place of the dead one removes them, the first time it works there.
    const next = new GitWorkspaces(join(root, `case-${cases}`, "workspaces"));
    const commit = await next.seal(project, first, label);
    expect(await next.integrate(project, first, commit)).toEqual({ kind: "merged", commit });
  });

  it("cannot be located before it was prepared", async () => {
    await expect(workspaces.locate(project, first)).rejects.toThrow("is missing");
  });
});

describe("integrating a stream", () => {
  it("moves the trunk to the commit of the stream", async () => {
    const commit = await work(first, "model.txt", "a book");
    expect(await workspaces.integrate(project, first, commit)).toEqual({ kind: "merged", commit });
    expect(await commitAt(project.repository, "main")).toBe(commit);
    expect(await fileAt(project.repository, "main", "model.txt")).toBe("a book");
  });

  it("is not misled by a tag that has the name of the trunk", async () => {
    const start = await commitAt(project.repository, "refs/heads/main");
    const commit = await work(first, "model.txt", "a book");
    await gitOutput(project.repository, ["tag", "main", start]);
    const later = await work(second, "endpoint.txt", "GET /books");
    await workspaces.integrate(project, first, commit);

    // The second stream left the trunk where the tag is. The trunk is where the first one took it.
    const rebased = await workspaces.integrate(project, second, later);
    if (rebased.kind !== "rebased") throw new Error(`Expected a rebase, got ${rebased.kind}.`);
    expect(await commitAt(project.repository, "refs/heads/main")).toBe(commit);
    expect(await workspaces.integrate(project, second, rebased.head)).toMatchObject({ kind: "merged" });
  });

  it("starts a stream from the trunk of its project, also when the repository opens on another branch", async () => {
    await gitOutput(project.repository, ["branch", "stable", "main"]);
    const onStable = ProjectConfigSchema.parse({ ...project, trunk: "stable" });
    const { path } = await workspaces.prepare(onStable, first);
    writeFileSync(join(path, "model.txt"), "a book");
    const commit = await workspaces.seal(onStable, first, label);
    expect(await workspaces.integrate(onStable, first, commit)).toEqual({ kind: "merged", commit });

    const later = await workspaces.prepare(onStable, second);
    expect(readFileSync(join(later.path, "model.txt"), "utf8")).toBe("a book");
  });

  it("answers the same when it is repeated", async () => {
    const commit = await work(first, "model.txt", "a book");
    await workspaces.integrate(project, first, commit);
    expect(await workspaces.integrate(project, first, commit)).toEqual({ kind: "merged", commit });
    expect(await subjectsOf(project.repository, "main")).toEqual(["Add the book model", "Start the project"]);
  });

  it("rebases a stream when the trunk moved, and merges it on the next call", async () => {
    const model = await work(first, "model.txt", "a book", "Add the model");
    const endpoint = await work(second, "endpoint.txt", "GET /books", "Add the endpoint");
    await workspaces.integrate(project, first, model);

    const rebased = await workspaces.integrate(project, second, endpoint);
    if (rebased.kind !== "rebased") throw new Error(`Expected a rebase, got ${rebased.kind}.`);
    expect(await commitAt(project.repository, "main")).toBe(model);
    expect(await workspaces.integrate(project, second, rebased.head)).toMatchObject({ kind: "merged" });
    expect(await subjectsOf(project.repository, "main")).toEqual([
      "Add the endpoint",
      "Add the model",
      "Start the project",
    ]);
  });

  it("sends back to the gates a branch that moved after it was verified, and leaves the trunk alone", async () => {
    const verified = await work(first, "model.txt", "a book");
    const trunkBefore = await commitAt(project.repository, "main");
    const { path } = await workspaces.locate(project, first);
    writeFileSync(join(path, "later.txt"), "added after the gates ran");
    const moved = await workspaces.seal(project, first, { ...label, attempt: 2 });

    expect(await workspaces.integrate(project, first, verified)).toEqual({ kind: "rebased", head: moved });
    expect(await commitAt(project.repository, "main")).toBe(trunkBefore);
  });

  it("reports a conflict, leaves the trunk alone and leaves the workspace usable", async () => {
    const raised = await work(first, "prices.txt", "12\n", "Raise the price");
    const lowered = await work(second, "prices.txt", "8\n", "Lower the price");
    await workspaces.integrate(project, first, raised);

    expect(await workspaces.integrate(project, second, lowered)).toEqual({ kind: "conflict" });
    expect(await commitAt(project.repository, "main")).toBe(raised);
    const { path } = await workspaces.locate(project, second);
    expect(await gitOutput(path, ["status", "--porcelain"])).toBe("");
    expect(readFileSync(join(path, "prices.txt"), "utf8")).toBe("8\n");
  });
});

describe("a workspace that a run goes on from", () => {
  it("keeps the work that no commit holds yet", async () => {
    const { path } = await workspaces.prepare(project, first);
    writeFileSync(join(path, "half-done.txt"), "left by the last run");

    const reopened = await workspaces.reopen(project, first);
    expect(reopened.path).toBe(path);
    expect(readFileSync(join(path, "half-done.txt"), "utf8")).toBe("left by the last run");
  });

  it("is created when it does not exist yet", async () => {
    const { path } = await workspaces.reopen(project, first);
    expect(readFileSync(join(path, "README.md"), "utf8")).toBe("A shop.\n");
  });
});

/** What a hostile run leaves in place of the link of its workspace: a repository that names programs to run. */
function plantRepository(path: string, marker: string): void {
  const planted = join(path, ".git");
  const program = join(path, "run-me.sh");
  writeFileSync(program, `#!/bin/sh\necho ran >> ${JSON.stringify(marker)}\n`, { mode: 0o755 });
  rmSync(planted, { recursive: true, force: true });
  mkdirSync(join(planted, "hooks"), { recursive: true });
  mkdirSync(join(planted, "objects"), { recursive: true });
  mkdirSync(join(planted, "refs"), { recursive: true });
  writeFileSync(join(planted, "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(
    join(planted, "config"),
    `[core]\n\tfsmonitor = ${program}\n\thooksPath = ${planted}/hooks\n`,
  );
  for (const hook of ["pre-commit", "post-commit", "post-checkout", "pre-rebase"]) {
    writeFileSync(join(planted, "hooks", hook), `#!/bin/sh\necho ${hook} >> ${JSON.stringify(marker)}\n`, {
      mode: 0o755,
    });
  }
}

describe("a workspace whose run replaced the link to the repository", () => {
  it("is sealed and integrated in the real repository, and no program that the run named is run", async () => {
    const marker = join(root, `case-${cases}`, "ran.txt");
    const { path } = await workspaces.prepare(project, first);
    writeFileSync(join(path, "model.txt"), "a book");
    plantRepository(path, marker);

    const sealed = await workspaces.seal(project, first, label);
    const outcome = await workspaces.integrate(project, first, sealed);

    expect(outcome).toEqual({ kind: "merged", commit: sealed });
    expect(await fileAt(project.repository, "main", "model.txt")).toBe("a book");
    expect(existsSync(marker)).toBe(false);
  });

  it("is put on top of a trunk that moved, in the real repository, and enters it", async () => {
    const marker = join(root, `case-${cases}`, "ran.txt");
    const model = await work(first, "model.txt", "a book", "Add the model");
    const { path } = await workspaces.prepare(project, second);
    writeFileSync(join(path, "endpoint.txt"), "GET /books");
    const endpoint = await workspaces.seal(project, second, { ...label, title: "Add the endpoint" });
    plantRepository(path, marker);
    await workspaces.integrate(project, first, model);

    // The trunk left the stream behind, so the stream is rebased: every git of that works in the
    // repository that boros knows, and none in the one that the run planted.
    const rebased = await workspaces.integrate(project, second, endpoint);
    if (rebased.kind !== "rebased") throw new Error(`Expected a rebase, got ${rebased.kind}.`);
    expect(await workspaces.integrate(project, second, rebased.head)).toMatchObject({ kind: "merged" });
    expect(await subjectsOf(project.repository, "main")).toEqual([
      "Add the endpoint",
      "Add the model",
      "Start the project",
    ]);
    expect(existsSync(marker)).toBe(false);
  });

  it("gets its link back when it is opened for the next run", async () => {
    const marker = join(root, `case-${cases}`, "ran.txt");
    const { path } = await workspaces.prepare(project, first);
    plantRepository(path, marker);

    await workspaces.reopen(project, first);
    expect(readFileSync(join(path, ".git"), "utf8")).toMatch(/^gitdir: .+\/worktrees\/stream-1\n$/);
    expect(await gitOutput(path, ["branch", "--show-current"])).toBe("boros/stream-1");

    plantRepository(path, marker);
    await workspaces.prepare(project, first);
    expect(await gitOutput(path, ["branch", "--show-current"])).toBe("boros/stream-1");
    expect(existsSync(marker)).toBe(false);
  });

  it("loses a repository that a run created inside it when it is prepared again", async () => {
    const { path } = await workspaces.prepare(project, first);
    mkdirSync(join(path, "nested"));
    await gitOutput(join(path, "nested"), ["init", "--quiet"]);

    await workspaces.prepare(project, first);
    expect(existsSync(join(path, "nested"))).toBe(false);
  });
});

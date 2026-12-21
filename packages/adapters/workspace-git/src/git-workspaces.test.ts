import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
const label = { step: 0, attempt: 1, title: "Add the book model" };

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

  it("cannot be located before it was prepared", async () => {
    await expect(workspaces.locate(project, first)).rejects.toThrow("is missing");
  });
});

describe("sealing a step", () => {
  it("commits what the run changed, under the title of the step, and names the run", async () => {
    const commit = await work(first, "model.txt", "a book");
    const { path } = await workspaces.locate(project, first);
    expect(await gitOutput(path, ["log", "-1", "--format=%B"])).toBe(
      "Add the book model\n\nBoros-Run: stream-1 step 0 attempt 1",
    );
    expect(await gitOutput(path, ["rev-parse", "HEAD"])).toBe(commit);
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
});

describe("integrating a stream", () => {
  it("moves the trunk to the commit of the stream", async () => {
    const commit = await work(first, "model.txt", "a book");
    expect(await workspaces.integrate(project, first)).toEqual({ kind: "merged", commit });
    expect(await commitAt(project.repository, "main")).toBe(commit);
    expect(await fileAt(project.repository, "main", "model.txt")).toBe("a book");
  });

  it("answers the same when it is repeated", async () => {
    const commit = await work(first, "model.txt", "a book");
    await workspaces.integrate(project, first);
    expect(await workspaces.integrate(project, first)).toEqual({ kind: "merged", commit });
    expect(await subjectsOf(project.repository, "main")).toEqual(["Add the book model", "Start the project"]);
  });

  it("rebases a stream when the trunk moved, and merges it on the next call", async () => {
    await work(first, "model.txt", "a book", "Add the model");
    await work(second, "endpoint.txt", "GET /books", "Add the endpoint");
    await workspaces.integrate(project, first);

    const rebased = await workspaces.integrate(project, second);
    expect(rebased.kind).toBe("rebased");
    expect(await workspaces.integrate(project, second)).toMatchObject({ kind: "merged" });
    expect(await subjectsOf(project.repository, "main")).toEqual([
      "Add the endpoint",
      "Add the model",
      "Start the project",
    ]);
  });

  it("reports a conflict, leaves the trunk alone and leaves the workspace usable", async () => {
    await work(first, "prices.txt", "12\n", "Raise the price");
    await work(second, "prices.txt", "8\n", "Lower the price");
    const merged = await workspaces.integrate(project, first);

    expect(await workspaces.integrate(project, second)).toEqual({ kind: "conflict" });
    expect(await commitAt(project.repository, "main")).toBe(merged.kind === "merged" ? merged.commit : "");
    const { path } = await workspaces.locate(project, second);
    expect(await gitOutput(path, ["status", "--porcelain"])).toBe("");
    expect(readFileSync(join(path, "prices.txt"), "utf8")).toBe("8\n");
  });
});

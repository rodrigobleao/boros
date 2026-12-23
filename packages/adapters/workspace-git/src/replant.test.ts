import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { StreamIdSchema } from "@boros/kernel";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { git, gitOutput } from "./git.ts";
import { GitWorkspaces } from "./git-workspaces.ts";
import { commitAt, createRepository, fileAt, subjectsOf } from "./testing/index.ts";

/** Each of these tests runs a real git a few dozen times, beside the whole suite. */
vi.setConfig({ testTimeout: 30_000 });

const root = mkdtempSync(join(tmpdir(), "boros-replant-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const first = StreamIdSchema.parse("stream-1");
const second = StreamIdSchema.parse("stream-2");
const label = { ask: 1, step: 0, attempt: 1, title: "Lower the price" };
const KEPT = "refs/boros/replanted/boros/stream-2";

let cases = 0;
let project: ProjectConfig;
let workspaces: GitWorkspaces;

beforeEach(async () => {
  const folder = join(root, `case-${++cases}`);
  const files = { "README.md": "A shop.\n", "prices.txt": "10\n", "old.txt": "to go\n" };
  const repository = await createRepository(folder, files);
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
  workspaces = new GitWorkspaces(join(folder, "workspaces"));
});

/** Writes files in the workspace of a stream and seals them as one step. A file given as nothing is removed. */
async function work(stream: typeof first, files: Record<string, string | undefined>, step = 0) {
  const { path } = await workspaces.reopen(project, stream);
  for (const [name, content] of Object.entries(files)) {
    if (content === undefined) rmSync(join(path, name));
    else writeFileSync(join(path, name), content);
  }
  return workspaces.seal(project, stream, { ...label, step, ask: step + 1 });
}

/** The second stream lowers the price, and the trunk takes a stream that raised it first. */
async function clashing() {
  const lowered = await work(second, { "prices.txt": "8\n", "notes.txt": "cheaper\n", "old.txt": undefined });
  const raised = await work(first, { "prices.txt": "12\n", "README.md": "A shop, with books.\n" });
  expect(await workspaces.integrate(project, first, raised)).toMatchObject({ kind: "merged" });
  expect(await workspaces.integrate(project, second, lowered)).toEqual({ kind: "conflict" });
  return { lowered, raised };
}

describe("the work of a stream that the trunk refused, put on top of the trunk", () => {
  it("leaves both versions of the lines that clash, marked, and the rest of the work as it was", async () => {
    const { raised } = await clashing();
    const replanted = await workspaces.replant(project, second);
    const { path } = replanted;
    expect(replanted).toEqual({ stream: second, path: (await workspaces.locate(project, second)).path });

    const prices = readFileSync(join(path, "prices.txt"), "utf8");
    expect(prices).toMatch(/^<<<<<<< [^\n]*\n12\n=======\n8\n>>>>>>> [^\n]*\n$/);
    expect(readFileSync(join(path, "notes.txt"), "utf8")).toBe("cheaper\n");
    expect(existsSync(join(path, "old.txt"))).toBe(false);
    expect(readFileSync(join(path, "README.md"), "utf8")).toBe("A shop, with books.\n");
    expect(await gitOutput(path, ["rev-parse", "HEAD"])).toBe(raised);
    expect(await gitOutput(path, ["branch", "--show-current"])).toBe("boros/stream-2");
  });

  it("holds its work as changes that no commit holds, with nothing staged and nothing left to settle in git", async () => {
    await clashing();
    const { path } = await workspaces.replant(project, second);

    // What git prints is trimmed, so the first line has lost the space that says "not staged".
    const loose = (await gitOutput(path, ["status", "--porcelain"])).split("\n").map((line) => line.trim());
    expect(loose.sort()).toEqual(["?? notes.txt", "D old.txt", "M prices.txt"]);
    expect(await gitOutput(path, ["diff", "--cached", "--name-only"])).toBe("");
    expect(await gitOutput(path, ["ls-files", "--unmerged"])).toBe("");
  });

  it("enters the trunk as one commit of the stream, once the lines are settled", async () => {
    const { raised } = await clashing();
    const { path } = await workspaces.replant(project, second);
    writeFileSync(join(path, "prices.txt"), "9\n");
    const settled = await workspaces.seal(project, second, { ...label, attempt: 2, ask: 5 });

    expect(await gitOutput(project.repository, ["rev-parse", `${settled}~1`])).toBe(raised);
    expect(await workspaces.integrate(project, second, settled)).toEqual({ kind: "merged", commit: settled });
    expect(await fileAt(project.repository, "main", "prices.txt")).toBe("9");
    expect(await fileAt(project.repository, "main", "notes.txt")).toBe("cheaper");
    expect(await subjectsOf(project.repository, "main")).toEqual([
      "Lower the price",
      "Lower the price",
      "Start the project",
    ]);
    expect((await git(project.repository, ["rev-parse", "--verify", "--quiet", KEPT])).ok).toBe(false);
  });

  it("is not said to be in the trunk when it seals nothing after that: none of its work is in a commit", async () => {
    const { lowered, raised } = await clashing();
    await workspaces.replant(project, second);
    // What was put in the folder is lost before it is sealed, as when the run that settles it undoes it all.
    await workspaces.prepare(project, second);
    const nothing = await workspaces.seal(project, second, { ...label, attempt: 2, ask: 5 });
    expect(nothing).toBe(raised);

    await expect(workspaces.integrate(project, second, nothing)).rejects.toThrow(
      `The stream stream-2 was put on top of the trunk again and sealed nothing: its work is in no commit of its branch, and is kept under ${KEPT}.`,
    );
    expect(await commitAt(project.repository, KEPT)).toBe(lowered);
    expect(await commitAt(project.repository, "refs/heads/boros/stream-2")).toBe(raised);
    expect((await workspaces.locate(project, second)).stream).toBe(second);
  });

  it("is in the trunk when the trunk took its commit and boros died before it gave the workspace back", async () => {
    await clashing();
    const { path } = await workspaces.replant(project, second);
    writeFileSync(join(path, "prices.txt"), "9\n");
    const settled = await workspaces.seal(project, second, { ...label, attempt: 2, ask: 5 });
    await gitOutput(project.repository, ["update-ref", "refs/heads/main", settled]);

    expect(await workspaces.integrate(project, second, settled)).toEqual({ kind: "merged", commit: settled });
    expect((await git(project.repository, ["rev-parse", "--verify", "--quiet", KEPT])).ok).toBe(false);
  });

  it("is another matter than a stream that sealed nothing and was never put there again, which enters", async () => {
    await workspaces.prepare(project, first);
    const nothing = await workspaces.seal(project, first, label);

    expect(await workspaces.integrate(project, first, nothing)).toEqual({ kind: "merged", commit: nothing });
  });

  it("is the whole work of a stream of several steps", async () => {
    await work(second, { "prices.txt": "8\n" }, 0);
    const done = await work(second, { "notes.txt": "cheaper\n" }, 1);
    const raised = await work(first, { "prices.txt": "12\n" });
    await workspaces.integrate(project, first, raised);
    expect(await workspaces.integrate(project, second, done)).toEqual({ kind: "conflict" });

    const { path } = await workspaces.replant(project, second);
    expect(readFileSync(join(path, "prices.txt"), "utf8")).toContain("=======\n8\n");
    expect(readFileSync(join(path, "notes.txt"), "utf8")).toBe("cheaper\n");
  });

  it("is done again from the same work when the order is given twice, whatever a run left in between", async () => {
    const { lowered } = await clashing();
    const { path } = await workspaces.replant(project, second);
    const marked = readFileSync(join(path, "prices.txt"), "utf8");
    expect(await commitAt(project.repository, KEPT)).toBe(lowered);
    writeFileSync(join(path, "prices.txt"), "half settled\n");
    writeFileSync(join(path, "scratch.txt"), "left by a run that died\n");

    await workspaces.replant(project, second);
    expect(readFileSync(join(path, "prices.txt"), "utf8")).toBe(marked);
    expect(existsSync(join(path, "scratch.txt"))).toBe(false);
    expect(readFileSync(join(path, "notes.txt"), "utf8")).toBe("cheaper\n");
    expect(await commitAt(project.repository, KEPT)).toBe(lowered);
  });

  it("goes on top of the trunk with nothing to settle when the two changed other lines", async () => {
    const noted = await work(second, { "notes.txt": "cheaper\n" });
    const raised = await work(first, { "prices.txt": "12\n" });
    await workspaces.integrate(project, first, raised);

    const { path } = await workspaces.replant(project, second);
    expect(readFileSync(join(path, "prices.txt"), "utf8")).toBe("12\n");
    expect(readFileSync(join(path, "notes.txt"), "utf8")).toBe("cheaper\n");
    expect(await gitOutput(path, ["status", "--porcelain"])).toBe("?? notes.txt");
    expect(await commitAt(project.repository, KEPT)).toBe(noted);
  });

  it("leaves the branch at the trunk, with the work loose, also when the trunk did not move", async () => {
    const noted = await work(second, { "notes.txt": "cheaper\n" });
    const { path } = await workspaces.replant(project, second);

    expect(await gitOutput(path, ["rev-parse", "HEAD"])).toBe(await commitAt(project.repository, "main"));
    expect(await gitOutput(path, ["status", "--porcelain"])).toBe("?? notes.txt");
    expect(await commitAt(project.repository, KEPT)).toBe(noted);
  });

  it("fails with what git said when the work cannot be put there for another reason, and marks nothing", async () => {
    await clashing();
    await gitOutput(project.repository, ["update-ref", "refs/heads/boros/stream-2", "main"]);
    await gitOutput(project.repository, ["update-ref", "-d", KEPT]);
    await expect(workspaces.replant(project, second)).rejects.toThrow(/refs\/boros\/replanted/);
  });

  it("says what git said when the work is there and still cannot be put on the trunk", async () => {
    await clashing();
    // A work that shares nothing with the trunk: git refuses to put the two together.
    const tree = await gitOutput(project.repository, ["rev-parse", "main^{tree}"]);
    const alien = await gitOutput(project.repository, ["commit-tree", tree, "-m", "From nowhere"]);
    await gitOutput(project.repository, ["update-ref", "refs/heads/boros/stream-2", alien]);
    await expect(workspaces.replant(project, second)).rejects.toThrow(
      /^The work of boros\/stream-2 could not be put on top of refs\/heads\/main\. Git said: \S/,
    );
  });
});

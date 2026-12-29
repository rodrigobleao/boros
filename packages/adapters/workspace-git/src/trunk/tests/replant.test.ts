import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { StreamIdSchema } from "@boros/kernel";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { GitWorkspaces } from "../../git-workspaces.ts";
import { git, gitOutput } from "../../shared/git.ts";
import { commitAt, createRepository, fileAt, subjectsOf, watchingGit } from "../../testing/index.ts";

const root = mkdtempSync(join(tmpdir(), "boros-replant-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const first = StreamIdSchema.parse("stream-1");
const second = StreamIdSchema.parse("stream-2");
const label = { ask: 1, step: 0, attempt: 1, title: "Lower the price" };
const KEPT = "refs/boros/replanted/boros/stream-2";
const BRANCH = "refs/heads/boros/stream-2";
const MARKED = /^<<<<<<< [^\n]*\n12\n=======\n8\n>>>>>>> [^\n]*\n$/;

let cases = 0;
let project: ProjectConfig;
let workspaces: GitWorkspaces;
/** Takes away the program that a test put before git. */
let unwatch = () => {};
afterEach(() => unwatch());

/** Makes the git that boros asks for fail when what it is asked matches a pattern of the shell. */
function failingAt(asked: string): void {
  unwatch = watchingGit(join(root, `case-${cases}`, "watching"), {
    before: `case "$*" in ${asked}) echo "fatal: no room left" >&2; exit 128 ;; esac`,
  });
}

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
  expect(await workspaces.integrate(project, second, lowered)).toEqual({
    kind: "conflict",
    clashing: { count: 1, paths: ["prices.txt"] },
  });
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
    expect(await workspaces.integrate(project, second, done)).toEqual({
      kind: "conflict",
      clashing: { count: 1, paths: ["prices.txt"] },
    });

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

  it("fails with what git said when the commits kept aside cannot be read, and is not taken for a stream with no work", async () => {
    const { lowered } = await clashing();
    const { path } = await workspaces.replant(project, second);
    failingAt('*"for-each-ref "*"refs/boros/replanted/"*');
    await expect(workspaces.replant(project, second)).rejects.toThrow(/no room left/);
    unwatch();
    expect(await commitAt(project.repository, KEPT)).toBe(lowered);
    expect(readFileSync(join(path, "notes.txt"), "utf8")).toBe("cheaper\n");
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

describe("a replanting that began and did not end", () => {
  it("is done again when the workspace is opened for a run that goes on: the work is back, with its marks", async () => {
    const { raised } = await clashing();
    // Done once to its end and asked again, as it may be: this time git cannot put the work there.
    const { path } = await workspaces.replant(project, second);
    failingAt('*"merge --squash "*');
    await expect(workspaces.replant(project, second)).rejects.toThrow(
      /could not be put on top.*no room left/s,
    );
    unwatch();
    // The folder holds the trunk, and the work of the stream is only in the commits kept aside.
    expect(readFileSync(join(path, "prices.txt"), "utf8")).toBe("12\n");
    expect(existsSync(join(path, "notes.txt"))).toBe(false);

    expect(await workspaces.reopen(project, second)).toEqual({ stream: second, path });
    expect(readFileSync(join(path, "prices.txt"), "utf8")).toMatch(MARKED);
    expect(readFileSync(join(path, "notes.txt"), "utf8")).toBe("cheaper\n");
    expect(await workspaces.marksLeft(project, second)).toMatchObject([
      { path: "prices.txt", line: 1 },
      { path: "prices.txt", line: 5 },
    ]);
    // Settled and sealed, it is the whole stream in one commit, and the trunk takes it.
    writeFileSync(join(path, "prices.txt"), "9\n");
    const settled = await workspaces.seal(project, second, { ...label, attempt: 2, ask: 5 });
    expect(await commitAt(project.repository, `${settled}~1`)).toBe(raised);
    expect(await workspaces.integrate(project, second, settled)).toEqual({ kind: "merged", commit: settled });
    expect(await fileAt(project.repository, "main", "notes.txt")).toBe("cheaper");
    expect((await git(project.repository, ["cat-file", "-e", "main:old.txt"])).ok).toBe(false);
  });

  it("is done again also when it stopped before the branch left the commits of the stream", async () => {
    const { lowered, raised } = await clashing();
    failingAt('*"reset --hard refs/heads/main"');
    await expect(workspaces.replant(project, second)).rejects.toThrow(/no room left/);
    unwatch();
    expect(await commitAt(project.repository, BRANCH)).toBe(lowered);

    const { path } = await workspaces.reopen(project, second);
    expect(await commitAt(project.repository, BRANCH)).toBe(raised);
    expect(readFileSync(join(path, "prices.txt"), "utf8")).toMatch(MARKED);
    expect(readFileSync(join(path, "notes.txt"), "utf8")).toBe("cheaper\n");
  });
});

describe("a replanting that ended", () => {
  it("is not done again when the workspace is opened: what the run settled since is kept", async () => {
    await clashing();
    const { path } = await workspaces.replant(project, second);
    writeFileSync(join(path, "prices.txt"), "9\n");
    writeFileSync(join(path, "notes.txt"), "settled by the run\n");

    await workspaces.reopen(project, second);
    expect(readFileSync(join(path, "prices.txt"), "utf8")).toBe("9\n");
    expect(readFileSync(join(path, "notes.txt"), "utf8")).toBe("settled by the run\n");
  });

  it("is not taken for one that did not end once the stream sealed what became of its work", async () => {
    await clashing();
    const { path } = await workspaces.replant(project, second);
    writeFileSync(join(path, "prices.txt"), "9\n");
    const settled = await workspaces.seal(project, second, { ...label, attempt: 2, ask: 5 });
    // A workspace that is made ready for a run forgets what the replanting left marked.
    await workspaces.prepare(project, second);
    writeFileSync(join(path, "half.txt"), "left by the last run\n");

    await workspaces.reopen(project, second);
    expect(readFileSync(join(path, "half.txt"), "utf8")).toBe("left by the last run\n");
    expect(readFileSync(join(path, "prices.txt"), "utf8")).toBe("9\n");
    expect(await commitAt(project.repository, BRANCH)).toBe(settled);
  });
});

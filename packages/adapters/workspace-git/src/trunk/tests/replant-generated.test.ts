import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { StreamIdSchema } from "@boros/kernel";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { GitWorkspaces } from "../../git-workspaces.ts";
import { gitOutput } from "../../shared/git.ts";
import { createRepository, watchingGit } from "../../testing/index.ts";

const root = mkdtempSync(join(tmpdir(), "boros-replant-generated-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const first = StreamIdSchema.parse("stream-1");
const second = StreamIdSchema.parse("stream-2");
const label = { ask: 1, step: 0, attempt: 1, title: "Lower the price" };
const LOCK = "pnpm-lock.yaml";
const LOCKED = "lock: 1\nleft: 1\nmiddle: 1\nright: 1\n";
const MARKED = /^<<<<<<< [^\n]*\n12\n=======\n8\n>>>>>>> [^\n]*\n$/;
const ANY_MARK = /^(<{7}|={7}|>{7})/m;

let cases = 0;
let folder: string;
let project: ProjectConfig;
let workspaces: GitWorkspaces;
let unwatch = () => {};
afterEach(() => unwatch());

beforeEach(async () => {
  folder = join(root, `case-${++cases}`);
  const files = { "prices.txt": "10\n", [LOCK]: LOCKED };
  const repository = await createRepository(folder, files);
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository, generated: [LOCK] });
  workspaces = new GitWorkspaces(join(folder, "workspaces"));
});

/** Writes files in the workspace of a stream and seals them as one step. A file given as nothing is removed. */
async function work(stream: typeof first, files: Record<string, string | undefined>) {
  const { path } = await workspaces.reopen(project, stream);
  for (const [name, content] of Object.entries(files)) {
    if (content === undefined) rmSync(join(path, name));
    else writeFileSync(join(path, name), content);
  }
  return workspaces.seal(project, stream, label);
}

/** The trunk takes the first stream, and refuses the second, whose work clashes with it. */
async function refused(
  trunk: Record<string, string | undefined>,
  stream: Record<string, string | undefined>,
) {
  const lowered = await work(second, stream);
  const raised = await work(first, trunk);
  expect(await workspaces.integrate(project, first, raised)).toMatchObject({ kind: "merged" });
  expect(await workspaces.integrate(project, second, lowered)).toMatchObject({ kind: "conflict" });
}

/** Every file of the workspace that git sees, with its text, and what git says of each. */
async function stateOf(path: string) {
  const status = await gitOutput(path, ["status", "--porcelain"]);
  const listed = await gitOutput(path, ["ls-files", "--cached", "--others", "--exclude-standard"]);
  const files = listed.split("\n").filter((name) => existsSync(join(path, name)));
  return { status, files: files.map((name) => [name, readFileSync(join(path, name), "utf8")]) };
}

describe("a file that a program makes, when the work of a stream is put on top of the trunk", () => {
  it("takes the text of the trunk when it clashed, and only the files that people write are left marked", async () => {
    const trunkLock = "lock: 2\nleft: 1\nmiddle: 1\nright: 1\n";
    await refused({ "prices.txt": "12\n", [LOCK]: trunkLock }, { "prices.txt": "8\n", [LOCK]: "lock: 3\n" });
    const { path } = await workspaces.replant(project, second);

    expect(readFileSync(join(path, LOCK), "utf8")).toBe(trunkLock);
    expect(readFileSync(join(path, "prices.txt"), "utf8")).toMatch(MARKED);
    expect(await gitOutput(path, ["status", "--porcelain"])).toBe("M prices.txt");
    expect(await gitOutput(path, ["ls-files", "--unmerged"])).toBe("");
    const marks = await workspaces.marksLeft(project, second);
    expect(marks.map((mark) => mark.path)).toEqual(["prices.txt", "prices.txt"]);
  });

  it("is taken from the trunk also when the link of the workspace is gone by then", async () => {
    await refused({ [LOCK]: "lock: 2\n" }, { [LOCK]: "lock: 3\n" });
    unwatch = watchingGit(join(folder, "watching"), {
      before: 'case "$*" in *"cat-file -e :"*) rm .git ;; esac',
    });
    const { path } = await workspaces.replant(project, second);

    expect(existsSync(join(path, ".git"))).toBe(false);
    expect(readFileSync(join(path, LOCK), "utf8")).toBe("lock: 2\n");
  });

  it("is taken from the trunk also when its name would be read as an option", async () => {
    const dashed = "-lock.yaml";
    project = ProjectConfigSchema.parse({ ...project, generated: [dashed] });
    await refused({ [dashed]: "lock: 2\n" }, { [dashed]: "lock: 3\n" });
    const { path } = await workspaces.replant(project, second);

    expect(readFileSync(join(path, dashed), "utf8")).toBe("lock: 2\n");
    expect(await workspaces.marksLeft(project, second)).toEqual([]);
  });

  it("is taken from the trunk also when the project file marks it as one that is to come", async () => {
    project = ProjectConfigSchema.parse({ ...project, generated: [{ path: LOCK, toCome: true }] });
    await refused({ [LOCK]: "lock: 2\n" }, { [LOCK]: "lock: 3\n" });
    const { path } = await workspaces.replant(project, second);

    expect(readFileSync(join(path, LOCK), "utf8")).toBe("lock: 2\n");
    expect(await workspaces.marksLeft(project, second)).toEqual([]);
  });

  it("leaves nothing marked when it was the only file that clashed", async () => {
    const trunkLock = "lock: 2\nleft: 1\nmiddle: 1\nright: 1\n";
    await refused({ [LOCK]: trunkLock }, { [LOCK]: "lock: 3\n", "notes.txt": "cheaper\n" });
    const { path } = await workspaces.replant(project, second);

    expect(readFileSync(join(path, LOCK), "utf8")).toBe(trunkLock);
    expect(readFileSync(join(path, "notes.txt"), "utf8")).toBe("cheaper\n");
    expect((await stateOf(path)).files.some(([, text]) => ANY_MARK.test(text ?? ""))).toBe(false);
    expect(await workspaces.marksLeft(project, second)).toEqual([]);
  });

  it("is gone when the trunk removed it and the stream changed it", async () => {
    await refused({ [LOCK]: undefined }, { [LOCK]: "lock: 3\n", "notes.txt": "cheaper\n" });
    const { path } = await workspaces.replant(project, second);

    expect(existsSync(join(path, LOCK))).toBe(false);
    expect(await gitOutput(path, ["status", "--porcelain"])).toBe("?? notes.txt");
    expect(await workspaces.marksLeft(project, second)).toEqual([]);
  });

  it("is the trunk's when the stream removed it and the trunk changed it", async () => {
    const trunkLock = "lock: 2\nleft: 1\nmiddle: 1\nright: 1\n";
    await refused({ [LOCK]: trunkLock }, { [LOCK]: undefined, "notes.txt": "cheaper\n" });
    const { path } = await workspaces.replant(project, second);

    expect(readFileSync(join(path, LOCK), "utf8")).toBe(trunkLock);
    expect(await gitOutput(path, ["status", "--porcelain"])).toBe("?? notes.txt");
    expect(await workspaces.marksLeft(project, second)).toEqual([]);
  });

  it("is not in the folder, and stops nothing, when the stream and the trunk renamed it to different places", async () => {
    await refused(
      { [LOCK]: undefined, "trunk-lock.yaml": LOCKED },
      { [LOCK]: undefined, "stream-lock.yaml": LOCKED },
    );
    const { path } = await workspaces.replant(project, second);

    expect(existsSync(join(path, LOCK))).toBe(false);
    expect(readFileSync(join(path, "trunk-lock.yaml"), "utf8")).toBe(LOCKED);
    expect(await gitOutput(path, ["ls-files", "--unmerged"])).toBe("");
    // A record was written, so the replanting ended and is not begun again.
    const once = await stateOf(path);
    await workspaces.reopen(project, second);
    expect(await stateOf(path)).toEqual(once);
  });

  it("keeps what git put together when it did not clash", async () => {
    await refused(
      { "prices.txt": "12\n", [LOCK]: "lock: 2\nleft: 1\nmiddle: 1\nright: 1\n" },
      { "prices.txt": "8\n", [LOCK]: "lock: 1\nleft: 1\nmiddle: 1\nright: 3\n" },
    );
    const { path } = await workspaces.replant(project, second);

    expect(readFileSync(join(path, LOCK), "utf8")).toBe("lock: 2\nleft: 1\nmiddle: 1\nright: 3\n");
    expect((await workspaces.marksLeft(project, second)).map((mark) => mark.path)).toEqual([
      "prices.txt",
      "prices.txt",
    ]);
  });

  it("is left marked like any other file in a project that does not name it", async () => {
    project = ProjectConfigSchema.parse({ ...project, generated: undefined });
    await refused({ [LOCK]: "lock: 2\nleft: 1\nmiddle: 1\nright: 1\n" }, { [LOCK]: "lock: 3\n" });
    const { path } = await workspaces.replant(project, second);

    expect(readFileSync(join(path, LOCK), "utf8")).toMatch(ANY_MARK);
    expect((await workspaces.marksLeft(project, second)).map((mark) => mark.path)).toContain(LOCK);
  });
});

describe("a replanting that takes a file of the trunk", () => {
  it("gives the same workspace and the same record when it is done again", async () => {
    await refused(
      { "prices.txt": "12\n", [LOCK]: "lock: 2\nleft: 1\nmiddle: 1\nright: 1\n" },
      { "prices.txt": "8\n", [LOCK]: "lock: 3\n", "notes.txt": "cheaper\n" },
    );
    const { path } = await workspaces.replant(project, second);
    const once = { state: await stateOf(path), marks: await workspaces.marksLeft(project, second) };
    writeFileSync(join(path, LOCK), "half made again\n");

    await workspaces.replant(project, second);
    expect({ state: await stateOf(path), marks: await workspaces.marksLeft(project, second) }).toEqual(once);
  });

  it("is done again whole when it stopped as it took the file of the trunk", async () => {
    const trunkLock = "lock: 2\nleft: 1\nmiddle: 1\nright: 1\n";
    await refused({ "prices.txt": "12\n", [LOCK]: trunkLock }, { "prices.txt": "8\n", [LOCK]: "lock: 3\n" });
    unwatch = watchingGit(join(folder, "watching"), {
      before: 'case "$*" in *"checkout-index "*) echo "fatal: no room left" >&2; exit 128 ;; esac',
    });
    await expect(workspaces.replant(project, second)).rejects.toThrow(/no room left/);
    unwatch();

    const { path } = await workspaces.reopen(project, second);
    expect(readFileSync(join(path, LOCK), "utf8")).toBe(trunkLock);
    expect(readFileSync(join(path, "prices.txt"), "utf8")).toMatch(MARKED);
    expect((await workspaces.marksLeft(project, second)).map((mark) => mark.path)).toEqual([
      "prices.txt",
      "prices.txt",
    ]);
  });
});

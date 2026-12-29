import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { GitWorkspaces } from "../../git-workspaces.ts";
import { gitOutput } from "../../shared/git.ts";
import { commitAt, commitLikeARun, createRepository } from "../../testing/index.ts";

const root = mkdtempSync(join(tmpdir(), "boros-git-patch-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const stream = StreamIdSchema.parse("stream-1");
const other = StreamIdSchema.parse("stream-2");
const first = { ask: 1, step: 0, attempt: 1, title: "Raise the price" };

/** Long enough that git sees the same file under another name, and not a new one. */
const CATALOGUE = Array.from({ length: 12 }, (_, line) => `book number ${line}\n`).join("");

let cases = 0;
let rounds = 0;
let project: ProjectConfig;
let workspaces: GitWorkspaces;

beforeEach(async () => {
  const folder = join(root, `case-${++cases}`);
  const repository = await createRepository(folder, {
    "README.md": "A shop.\n",
    "prices.txt": "10\n",
    "old.txt": "to be removed\n",
    "catalogue.txt": CATALOGUE,
    ".gitignore": "*.log\n",
  });
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
  workspaces = new GitWorkspaces(join(folder, "workspaces"));
});

/** The file of what a stream changes, as a new round of gates is told of it. */
async function fileOf(of: typeof stream, at = project): Promise<string> {
  const round = EffectIdSchema.parse(`round-${++rounds}`);
  return (await workspaces.candidate(at, of, round)).patch;
}

async function patchOf(of: typeof stream): Promise<string> {
  return readFileSync(await fileOf(of), "utf8");
}

/** The lines of a patch that add or remove a line of a file, and the ones that name the files. */
function told(patch: string): string[] {
  return patch.split("\n").filter((line) => /^(?:\+|-|rename )/.test(line));
}

describe("what a stream changes, written as a patch", () => {
  it("says what the candidate holds against the trunk: what changed, what is new, what is gone, and not what is ignored", async () => {
    const { path } = await workspaces.prepare(project, stream);
    writeFileSync(join(path, "prices.txt"), "12\n");
    writeFileSync(join(path, "note.txt"), "not committed yet\n");
    rmSync(join(path, "old.txt"));
    writeFileSync(join(path, "debug.log"), "noise\n");

    expect(told(await patchOf(stream))).toEqual([
      "--- /dev/null",
      "+++ b/note.txt",
      "+not committed yet",
      "--- a/old.txt",
      "+++ /dev/null",
      "-to be removed",
      "--- a/prices.txt",
      "+++ b/prices.txt",
      "-10",
      "+12",
    ]);
  });

  it("is the change of the commit that sealing then makes, to the letter", async () => {
    const { path } = await workspaces.prepare(project, stream);
    writeFileSync(join(path, "prices.txt"), "12\n");
    writeFileSync(join(path, "note.txt"), "a note\n");
    const fork = await commitAt(project.repository, "main");

    const before = await patchOf(stream);
    const head = await workspaces.seal(project, stream, first);

    const plain = ["--no-color", "--no-ext-diff", "--no-textconv", "--find-renames"];
    expect(before.trim()).toBe(await gitOutput(project.repository, ["diff", ...plain, fork, head]));
    expect(before.endsWith("\n")).toBe(true);
  });

  it("holds the steps that are sealed and the work that is not, and nothing that the trunk took in since", async () => {
    const { path } = await workspaces.prepare(project, stream);
    writeFileSync(join(path, "prices.txt"), "12\n");
    await workspaces.seal(project, stream, first);
    writeFileSync(join(path, "note.txt"), "a note\n");
    // Another stream gets into the trunk in the meantime.
    const elsewhere = await workspaces.prepare(project, other);
    writeFileSync(join(elsewhere.path, "elsewhere.txt"), "of another stream\n");
    const sealed = await workspaces.seal(project, other, first);
    expect(await workspaces.integrate(project, other, sealed)).toMatchObject({ kind: "merged" });

    expect(told(await patchOf(stream))).toEqual([
      "--- /dev/null",
      "+++ b/note.txt",
      "+a note",
      "--- a/prices.txt",
      "+++ b/prices.txt",
      "-10",
      "+12",
    ]);
  });

  it("says that a file moved, so that its lines do not count as new", async () => {
    const { path } = await workspaces.prepare(project, stream);
    renameSync(join(path, "catalogue.txt"), join(path, "books.txt"));

    expect(told(await patchOf(stream))).toEqual(["rename from catalogue.txt", "rename to books.txt"]);
  });

  it("writes a path as it is, in whatever alphabet", async () => {
    const { path } = await workspaces.prepare(project, stream);
    writeFileSync(join(path, "façade.txt"), "12\n");

    expect(told(await patchOf(stream))).toContain("+++ b/façade.txt");
  });

  it("is the same whatever the repository is set to do with a comparison", async () => {
    const { path } = await workspaces.prepare(project, stream);
    writeFileSync(join(path, "prices.txt"), "12\n");
    renameSync(join(path, "catalogue.txt"), join(path, "books.txt"));
    const plain = await patchOf(stream);
    // Colors, moves taken for new files, a program to compare with and a program to read files with.
    const marker = join(path, "..", "ran-a-program");
    const program = `sh -c 'echo ran > ${marker}; echo CONVERTED'`;
    for (const [name, value] of [
      ["color.diff", "always"],
      ["diff.renames", "false"],
      ["diff.external", program],
      ["diff.reader.textconv", program],
    ]) {
      await gitOutput(project.repository, ["config", name ?? "", value ?? ""]);
    }
    writeFileSync(join(path, ".gitattributes"), "*.txt diff=reader\n");
    const set = await patchOf(stream);

    expect(told(set)).toEqual([
      "--- /dev/null",
      "+++ b/.gitattributes",
      "+*.txt diff=reader",
      "rename from catalogue.txt",
      "rename to books.txt",
      "--- a/prices.txt",
      "+++ b/prices.txt",
      "-10",
      "+12",
    ]);
    expect(set.replace(/^diff --git a\/\.gitattributes[\s\S]*?(?=^diff --git )/m, "")).toBe(plain);
    expect(existsSync(marker)).toBe(false);
  });

  it("holds every line of a file that the workspace tells git not to compare, or that git takes for no text", async () => {
    const { path } = await workspaces.prepare(project, stream);
    writeFileSync(join(path, ".gitattributes"), "prices.txt -diff\n");
    writeFileSync(join(path, "prices.txt"), "12\n");
    writeFileSync(join(path, "note.txt"), "a byte that no text holds: \0\n");

    expect(told(await patchOf(stream))).toEqual([
      "--- /dev/null",
      "+++ b/.gitattributes",
      "+prices.txt -diff",
      "--- /dev/null",
      "+++ b/note.txt",
      "+a byte that no text holds: \0",
      "--- a/prices.txt",
      "+++ b/prices.txt",
      "-10",
      "+12",
    ]);
  });

  it("starts from the last commit: a file that the project ignores and still tracks is in it as the commit would have it", async () => {
    const { path } = await workspaces.prepare(project, stream);
    writeFileSync(join(path, "kept.log"), "tracked all the same\n");
    await gitOutput(path, ["add", "--force", "kept.log"]);
    await commitLikeARun(path, "Keep the log");
    writeFileSync(join(path, "kept.log"), "changed\n");
    writeFileSync(join(path, "other.log"), "ignored and not tracked\n");

    expect(told(await patchOf(stream))).toEqual(["--- /dev/null", "+++ b/kept.log", "+changed"]);
  });

  it("is worked out by the repository that boros knows, whatever the folder says its repository is", async () => {
    const { path } = await workspaces.prepare(project, stream);
    writeFileSync(join(path, "prices.txt"), "12\n");
    // A run put a repository of its own where the link of the workspace was.
    rmSync(join(path, ".git"), { recursive: true, force: true });
    await gitOutput(path, ["init", "--quiet", "--initial-branch=main"]);

    expect(told(await patchOf(stream))).toEqual(["--- a/prices.txt", "+++ b/prices.txt", "-10", "+12"]);
  });

  it("fails with what git said when the trunk is not there, and leaves no file behind", async () => {
    await workspaces.prepare(project, stream);
    const lost = ProjectConfigSchema.parse({ ...project, trunk: "no-such-trunk" });

    await expect(fileOf(stream, lost)).rejects.toThrow(
      /^git merge-base [0-9a-f]{40} refs\/heads\/no-such-trunk failed in /,
    );
    expect(existsSync(join(root, `case-${cases}`, "workspaces", ".exports", "stream-1.patch"))).toBe(false);
  });

  it("is nothing at all for a stream that changed nothing", async () => {
    await workspaces.prepare(project, stream);
    expect(await patchOf(stream)).toBe("");
  });

  it("leaves the workspace, what it would commit and its branch as they were", async () => {
    const { path } = await workspaces.prepare(project, stream);
    writeFileSync(join(path, "prices.txt"), "12\n");
    writeFileSync(join(path, "note.txt"), "a note\n");
    // What the run had told git to commit stays told, and what it had not stays untold.
    await gitOutput(path, ["add", "prices.txt"]);
    const status = () => gitOutput(path, ["status", "--porcelain"]);
    const before = { status: await status(), head: await commitAt(project.repository, "boros/stream-1") };

    await fileOf(stream);

    expect(await status()).toBe(before.status);
    expect(before.status).toBe("M  prices.txt\n?? note.txt");
    expect(await commitAt(project.repository, "boros/stream-1")).toBe(before.head);
  });

  it("is written again for each round into the same file, beside the workspaces and inside none, with nothing else left there", async () => {
    const { path } = await workspaces.prepare(project, stream);
    writeFileSync(join(path, "prices.txt"), "12\n");
    const file = await fileOf(stream);
    expect(readFileSync(file, "utf8")).toContain("+12");

    writeFileSync(join(path, "prices.txt"), "15\n");
    expect(await fileOf(stream)).toBe(file);
    expect(await fileOf(stream)).toBe(file);

    expect(readFileSync(file, "utf8")).toContain("+15");
    expect(readFileSync(file, "utf8")).not.toContain("+12");
    expect(file.startsWith(`${path}/`)).toBe(false);
    expect(readdirSync(dirname(file))).toEqual(["stream-1.patch"]);
  });

  it("needs the workspace of the stream, and says so when there is none", async () => {
    await expect(fileOf(stream)).rejects.toThrow("The workspace of the stream stream-1 is missing.");
  });
});

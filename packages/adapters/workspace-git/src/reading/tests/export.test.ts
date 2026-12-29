import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { GitWorkspaces } from "../../git-workspaces.ts";
import { gitOutput } from "../../shared/git.ts";
import { commitAt, commitLikeARun, createRepository } from "../../testing/index.ts";

const root = mkdtempSync(join(tmpdir(), "boros-git-export-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const stream = StreamIdSchema.parse("stream-1");
const label = { ask: 1, step: 0, attempt: 1, title: "Add the book model" };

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
    ".gitignore": "node_modules/\n*.log\nbuilt/\n",
    "src/model.txt": "a book\n",
  });
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
  workspaces = new GitWorkspaces(join(folder, "workspaces"));
});

/** The folder that holds the files of the candidate that a new round of gates takes of the stream. */
async function exported(): Promise<string> {
  const round = EffectIdSchema.parse(`round-${++rounds}`);
  const { commit } = await workspaces.candidate(project, stream, round);
  return workspaces.export(project, stream, commit);
}

/** Every file under a folder, by its path from there. */
function filesIn(folder: string, prefix = ""): string[] {
  return readdirSync(join(folder, prefix), { withFileTypes: true })
    .flatMap((entry) => {
      const path = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      return entry.isDirectory() ? filesIn(folder, path) : [path];
    })
    .sort();
}

describe("the files of the candidate of a stream, as sealing would commit them", () => {
  it("are what the workspace held when the candidate was taken: what changed, what is new, and not what is gone or ignored", async () => {
    const { path } = await workspaces.prepare(project, stream);
    writeFileSync(join(path, "prices.txt"), "12\n");
    writeFileSync(join(path, "src/new.txt"), "not committed yet\n");
    rmSync(join(path, "old.txt"));
    mkdirSync(join(path, "node_modules/lib"), { recursive: true });
    writeFileSync(join(path, "node_modules/lib/index.js"), "of the machine, not of the project\n");
    writeFileSync(join(path, "debug.log"), "noise\n");

    const tree = await exported();

    expect(filesIn(tree)).toEqual([".gitignore", "README.md", "prices.txt", "src/model.txt", "src/new.txt"]);
    expect(readFileSync(join(tree, "prices.txt"), "utf8")).toBe("12\n");
    expect(readFileSync(join(tree, "src/new.txt"), "utf8")).toBe("not committed yet\n");
  });

  it("are exactly the files of the commit that sealing then makes", async () => {
    const { path } = await workspaces.prepare(project, stream);
    writeFileSync(join(path, "prices.txt"), "12\n");
    writeFileSync(join(path, "src/new.txt"), "new\n");
    rmSync(join(path, "old.txt"));
    writeFileSync(join(path, "debug.log"), "noise\n");

    const copied = filesIn(await exported());
    const head = await workspaces.seal(project, stream, label);

    const committed = (await gitOutput(project.repository, ["ls-tree", "-r", "--name-only", head])).split(
      "\n",
    );
    expect(copied).toEqual(committed.sort());
  });

  it("keep a file that the project ignores and still tracks, as the commit does", async () => {
    const { path } = await workspaces.prepare(project, stream);
    mkdirSync(join(path, "built"));
    writeFileSync(join(path, "built/kept.txt"), "tracked all the same\n");
    await gitOutput(path, ["add", "--force", "built/kept.txt"]);
    await commitLikeARun(path, "Keep what was built");
    writeFileSync(join(path, "built/kept.txt"), "changed\n");
    writeFileSync(join(path, "built/other.txt"), "ignored and not tracked\n");

    const tree = await exported();

    expect(readFileSync(join(tree, "built/kept.txt"), "utf8")).toBe("changed\n");
    expect(existsSync(join(tree, "built/other.txt"))).toBe(false);
  });

  it("keep what can be run as something that can be run, and a link as a link", async () => {
    const { path } = await workspaces.prepare(project, stream);
    writeFileSync(join(path, "check.sh"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(path, "check.sh"), 0o755);
    symlinkSync("prices.txt", join(path, "latest"));

    const tree = await exported();

    expect(lstatSync(join(tree, "check.sh")).mode & 0o111).not.toBe(0);
    expect(lstatSync(join(tree, "latest")).isSymbolicLink()).toBe(true);
    expect(existsSync(join(tree, ".git"))).toBe(false);
  });

  it("leave the workspace, its index and its branch as they were", async () => {
    const { path } = await workspaces.prepare(project, stream);
    writeFileSync(join(path, "prices.txt"), "12\n");
    writeFileSync(join(path, "src/new.txt"), "new\n");
    const status = () => gitOutput(path, ["status", "--porcelain"]);
    const before = { status: await status(), head: await commitAt(project.repository, "boros/stream-1") };

    await exported();

    expect(await status()).toBe(before.status);
    expect(before.status).toContain("?? src/new.txt");
    expect(await commitAt(project.repository, "boros/stream-1")).toBe(before.head);
    expect(readFileSync(join(path, "prices.txt"), "utf8")).toBe("12\n");
  });

  it("are written again for each round, with nothing left of the round before", async () => {
    const { path } = await workspaces.prepare(project, stream);
    writeFileSync(join(path, "first.txt"), "1\n");
    const tree = await exported();
    expect(filesIn(tree)).toContain("first.txt");

    rmSync(join(path, "first.txt"));
    writeFileSync(join(path, "second.txt"), "2\n");
    expect(await exported()).toBe(tree);
    expect(await exported()).toBe(tree);

    expect(filesIn(tree)).toContain("second.txt");
    expect(filesIn(tree)).not.toContain("first.txt");
    expect(readdirSync(join(tree, "..")).filter((name) => name.includes("index"))).toEqual([]);
  });

  it("are written again over a folder that a gate left with no leave to write in it", async () => {
    await workspaces.prepare(project, stream);
    const tree = await exported();
    const store = join(tree, "node_modules", "store");
    mkdirSync(store, { recursive: true });
    writeFileSync(join(store, "package.txt"), "installed\n");
    chmodSync(store, 0o500);

    expect(await exported()).toBe(tree);
    expect(filesIn(tree)).toEqual([".gitignore", "README.md", "old.txt", "prices.txt", "src/model.txt"]);
  });

  it("are in a folder that is no workspace of a stream", async () => {
    await workspaces.prepare(project, stream);
    const tree = await exported();
    const { path } = await workspaces.locate(project, stream);
    expect(tree.startsWith(`${path}/`)).toBe(false);
    expect(StreamIdSchema.safeParse(".exports").success).toBe(false);
  });
});

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { StreamIdSchema } from "@boros/kernel";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { GitWorkspaces } from "../../git-workspaces.ts";
import { gitOutput } from "../../shared/git.ts";
import { createRepository } from "../../testing/index.ts";

const root = mkdtempSync(join(tmpdir(), "boros-git-tracked-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const stream = StreamIdSchema.parse("stream-1");

let cases = 0;
let folder: string;
let project: ProjectConfig;
let workspaces: GitWorkspaces;

beforeEach(async () => {
  folder = join(root, `case-${++cases}`);
  const repository = await createRepository(folder, {
    "README.md": "A shop.\n",
    "src/model.ts": "export const book = 1;\n",
    "src/routes/books.ts": "export const books = [];\n",
    "docs/résumé draft.md": "10\n",
    ".gitignore": "*.log\nnode_modules/\n",
  });
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
  workspaces = new GitWorkspaces(join(folder, "workspaces"));
});

const TRACKED = [".gitignore", "README.md", "docs/résumé draft.md", "src/model.ts", "src/routes/books.ts"];

describe("the files that git tracks in the workspace of a stream", () => {
  it("are named from the top of the workspace, as they are written, in whatever alphabet", async () => {
    await workspaces.prepare(project, stream);
    expect(await workspaces.tracked(project, stream)).toEqual(TRACKED);
  });

  it("are not what the project ignores, and not what nobody added yet", async () => {
    const { path } = await workspaces.prepare(project, stream);
    writeFileSync(join(path, "debug.log"), "ignored\n");
    mkdirSync(join(path, "node_modules", "dep"), { recursive: true });
    writeFileSync(join(path, "node_modules", "dep", "index.js"), "ignored\n");
    writeFileSync(join(path, "draft.md"), "not added\n");

    expect(await workspaces.tracked(project, stream)).toEqual(TRACKED);
  });

  it("are what git has on record: no file of the folder is read for the answer", async () => {
    const { path } = await workspaces.prepare(project, stream);
    rmSync(join(path, "src"), { recursive: true });

    expect(await workspaces.tracked(project, stream)).toEqual(TRACKED);
  });

  it("are asked of the repository that boros knows, whatever the folder says its repository is, and nothing the folder names is run", async () => {
    const marker = join(folder, "ran.txt");
    const program = join(folder, "program.sh");
    writeFileSync(program, `#!/bin/sh\necho ran >> ${JSON.stringify(marker)}\n`, { mode: 0o755 });
    const { path } = await workspaces.prepare(project, stream);
    // A run put a repository of its own where the link of the workspace was: it tracks one file, and names a program.
    rmSync(join(path, ".git"), { recursive: true, force: true });
    await gitOutput(path, ["init", "--quiet", "--initial-branch=main"]);
    writeFileSync(join(path, "planted.txt"), "planted\n");
    await gitOutput(path, ["add", "planted.txt"]);
    writeFileSync(join(path, ".git", "config"), `[core]\n\tfsmonitor = ${program}\n`, { flag: "a" });

    expect(await workspaces.tracked(project, stream)).toEqual(TRACKED);
    expect(existsSync(marker)).toBe(false);
  });

  it("are read without taking a lock: one that a dead git left behind neither stops the answer nor is removed", async () => {
    await workspaces.prepare(project, stream);
    const lock = join(project.repository, "worktrees", "stream-1", "index.lock");
    writeFileSync(lock, "");

    expect(await workspaces.tracked(project, stream)).toEqual(TRACKED);
    expect(existsSync(lock)).toBe(true);
  });

  it("cannot be told of a stream that has no workspace, and says so", async () => {
    await expect(workspaces.tracked(project, stream)).rejects.toThrow(
      "The workspace of the stream stream-1 is missing.",
    );
  });
});

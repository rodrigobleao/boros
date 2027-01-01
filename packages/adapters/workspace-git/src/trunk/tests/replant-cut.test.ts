import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { StreamIdSchema } from "@boros/kernel";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GitWorkspaces } from "../../git-workspaces.ts";
import { expectOrderFailsWhenCut, whileGitFailsAt } from "../../testing/cut-git.ts";
import { createRepository } from "../../testing/index.ts";

vi.mock("node:child_process", async (actual) => ({
  ...(await actual<object>()),
  execFile: (await import("../../testing/played-git.ts")).execFile,
}));

const root = mkdtempSync(join(tmpdir(), "boros-replant-cut-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const first = StreamIdSchema.parse("stream-1");
const second = StreamIdSchema.parse("stream-2");
const LOCK = "pnpm-lock.yaml";
const MARKED = /^<<<<<<< [^\n]*\n12\n=======\n8\n>>>>>>> [^\n]*\n$/;
const TRUNK_HAS_LOCK = `cat-file -e :2:${LOCK}`;
const KEPT = "rev-parse refs/boros/replanted/boros/stream-2";
const ALL_IN_TRUNK = "merge-base --is-ancestor HEAD refs/heads/main";

let cases = 0;
let project: ProjectConfig;
let workspaces: GitWorkspaces;
let path: string;

async function sealFiles(stream: typeof first, files: Readonly<Record<string, string>>) {
  const place = (await workspaces.reopen(project, stream)).path;
  for (const [name, text] of Object.entries(files)) writeFileSync(join(place, name), text);
  return workspaces.seal(project, stream, { ask: 1, step: 0, attempt: 1, title: "Change the price" });
}

const read = (name: string) => readFileSync(join(path, name), "utf8");
const replant = () => workspaces.replant(project, second);
const expectCutAt = (words: string, folder: string, order: () => Promise<unknown>) =>
  expectOrderFailsWhenCut(project.repository, { words, folder }, order);

beforeEach(async () => {
  const folder = join(root, `case-${++cases}`);
  const repository = await createRepository(folder, { "prices.txt": "10\n", [LOCK]: "lock: 1\n" });
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository, generated: [LOCK] });
  workspaces = new GitWorkspaces(join(folder, "workspaces"));
  path = join(folder, "workspaces", second);
  await sealFiles(second, { "prices.txt": "8\n", [LOCK]: "lock: 3\n" });
  const raised = await sealFiles(first, { "prices.txt": "12\n", [LOCK]: "lock: 2\n" });
  expect(await workspaces.integrate(project, first, raised)).toMatchObject({ kind: "merged" });
});

describe("the work of a stream put on top of the trunk, when the limit of git cuts one answer", () => {
  it("does not lose a file that a program makes and that the trunk holds", async () => {
    await replant();
    await expectCutAt(TRUNK_HAS_LOCK, path, replant);

    await workspaces.reopen(project, second);
    expect(read(LOCK)).toBe("lock: 2\n");
    expect(read("prices.txt")).toMatch(MARKED);
    await whileGitFailsAt(TRUNK_HAS_LOCK, replant);
    expect(existsSync(join(path, LOCK))).toBe(false);
  });

  it("is not handed to a run as whole when it is half done", async () => {
    await replant();
    await expectCutAt(TRUNK_HAS_LOCK, path, replant);
    const reopen = () => workspaces.reopen(project, second);
    const pathsLeftMarked = async () =>
      (await workspaces.marksLeft(project, second)).map((mark) => mark.path);

    await expectCutAt(KEPT, project.repository, reopen);
    expect(await pathsLeftMarked()).toEqual([]);
    await whileGitFailsAt(KEPT, reopen);
    expect(await pathsLeftMarked()).toEqual([]);
    await reopen();
    expect(await pathsLeftMarked()).toEqual(["prices.txt", "prices.txt"]);
  });

  it("is not made ready for a run that could not be told which marks its steps hold", async () => {
    await replant();
    await workspaces.seal(project, second, { ask: 2, step: 0, attempt: 2, title: "Leave the marks" });
    const prepare = () => workspaces.prepare(project, second);
    const linesLeftMarked = async () => (await workspaces.marksLeft(project, second)).map(({ line }) => line);

    await expectCutAt(ALL_IN_TRUNK, path, prepare);
    expect(await linesLeftMarked()).toEqual([1, 5]);
    await whileGitFailsAt(ALL_IN_TRUNK, prepare);
    expect(await linesLeftMarked()).toEqual([1, 5]);
  });
});

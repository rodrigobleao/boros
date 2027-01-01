import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { StreamIdSchema } from "@boros/kernel";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { GitWorkspaces } from "../../git-workspaces.ts";
import { gitOutput } from "../../shared/git.ts";
import { commitAt, commitLikeARun, createRepository, watchingGit } from "../../testing/index.ts";

const root = mkdtempSync(join(tmpdir(), "boros-replant-no-work-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const stream = StreamIdSchema.parse("stream-1");
const other = StreamIdSchema.parse("stream-2");
const TRUNK = "refs/heads/main";

let cases = 0;
let project: ProjectConfig;
let workspaces: GitWorkspaces;
let unwatch = () => {};
afterEach(() => unwatch());

function watchBefore(shell: string): void {
  unwatch = watchingGit(join(root, `case-${cases}`, "watching"), { before: shell });
}

beforeEach(async () => {
  const folder = join(root, `case-${++cases}`);
  const repository = await createRepository(folder, { "prices.txt": "10\n" });
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
  workspaces = new GitWorkspaces(join(folder, "workspaces"));
});

async function sealFileOfOtherStream(name: string) {
  const { path } = await workspaces.prepare(project, other);
  writeFileSync(join(path, name), "other work\n");
  return workspaces.seal(project, other, { ask: 1, step: 0, attempt: 1, title: `Add ${name}` });
}

async function expectCleanAt(path: string, commit: string): Promise<void> {
  expect(await commitAt(project.repository, `refs/heads/boros/${stream}`)).toBe(commit);
  expect(await gitOutput(path, ["rev-parse", "HEAD"])).toBe(commit);
  expect(await gitOutput(path, ["branch", "--show-current"])).toBe(`boros/${stream}`);
  expect(await gitOutput(path, ["status", "--porcelain"])).toBe("");
}

describe("a stream with no commit of its own, put on top of the trunk", () => {
  it("is on its branch at the trunk with a clean folder, and no commit is kept aside for it", async () => {
    const { path } = await workspaces.prepare(project, stream);
    const entered = await sealFileOfOtherStream("maps.txt");
    await workspaces.integrate(project, other, entered);
    writeFileSync(join(path, "prices.txt"), "8\n");
    writeFileSync(join(path, "scratch.txt"), "left by a run\n");

    await workspaces.replant(project, stream);
    await expectCleanAt(path, entered);
    expect(await gitOutput(project.repository, ["for-each-ref", "refs/boros/replanted"])).toBe("");
  });

  it("holds nothing loose when the trunk moves again right after the branch was put on it", async () => {
    const { path } = await workspaces.prepare(project, stream);
    const start = await commitAt(project.repository, TRUNK);
    const later = await sealFileOfOtherStream("maps.txt");
    watchBefore(
      `case "$*" in *"merge --squash "*) "$REAL_GIT" --git-dir='${project.repository}' update-ref ${TRUNK} ${later} ;; esac`,
    );
    await workspaces.replant(project, stream);
    unwatch();

    expect(await commitAt(project.repository, TRUNK)).toBe(later);
    await expectCleanAt(path, start);
  });

  it("ends the same when the order is given again after git stopped midway", async () => {
    const { path } = await workspaces.prepare(project, stream);
    const entered = await sealFileOfOtherStream("maps.txt");
    await workspaces.integrate(project, other, entered);
    writeFileSync(join(path, "scratch.txt"), "left by a run\n");
    watchBefore(`case "$*" in *"clean -ffd"*) echo "fatal: no room left" >&2; exit 128 ;; esac`);
    await expect(workspaces.replant(project, stream)).rejects.toThrow(/no room left/);
    unwatch();
    expect(existsSync(join(path, "scratch.txt"))).toBe(true);

    await workspaces.replant(project, stream);
    await expectCleanAt(path, entered);
  });
});

describe("a stream whose work was replanted, and whose trunk moves again", () => {
  async function sealFiles(files: Record<string, string>): Promise<string> {
    const { path } = await workspaces.prepare(project, stream);
    for (const [name, content] of Object.entries(files)) writeFileSync(join(path, name), content);
    await workspaces.seal(project, stream, { ask: 1, step: 0, attempt: 1, title: "Lower the price" });
    return path;
  }

  async function moveTrunk(name: string, content: string): Promise<string> {
    const { path } = await workspaces.prepare(project, other);
    await gitOutput(path, ["reset", "--hard", TRUNK]);
    writeFileSync(join(path, name), content);
    await commitLikeARun(path, `Change ${name}`);
    await gitOutput(path, ["update-ref", TRUNK, "HEAD"]);
    return commitAt(project.repository, TRUNK);
  }

  it("has a replanting that did not end done first when all its work is put on the trunk, and loses none", async () => {
    const path = await sealFiles({ "prices.txt": "8\n", "notes.txt": "cheaper\n" });
    await moveTrunk("prices.txt", "12\n");
    watchBefore(`case "$*" in *"merge --squash "*) echo "fatal: no room left" >&2; exit 128 ;; esac`);
    await expect(workspaces.replant(project, stream)).rejects.toThrow(/no room left/);
    unwatch();
    const trunk = await moveTrunk("maps.txt", "a map\n");
    await workspaces.putOnTrunk(project, stream);

    expect(await commitAt(project.repository, `refs/heads/boros/${stream}`)).toBe(trunk);
    expect(readFileSync(join(path, "notes.txt"), "utf8")).toBe("cheaper\n");
    expect(readFileSync(join(path, "maps.txt"), "utf8")).toBe("a map\n");
    expect(readFileSync(join(path, "prices.txt"), "utf8")).toMatch(/^<{7} [^\n]*\n12\n={7}\n8\n>{7} /);
  });

  it("has none of its files named once it is made ready again, also where the trunk shows marks, and is replanted when it goes on", async () => {
    const shown = "<<<<<<< how a clash looks\n";
    const path = await sealFiles({ "prices.txt": "8\n" });
    await moveTrunk("prices.txt", shown);
    await workspaces.replant(project, stream);
    expect(await workspaces.marksLeft(project, stream)).not.toEqual([]);
    await workspaces.prepare(project, stream);
    expect(readFileSync(join(path, "prices.txt"), "utf8")).toBe(shown);
    expect(await workspaces.marksLeft(project, stream)).toEqual([]);

    await workspaces.reopen(project, stream);
    expect(readFileSync(join(path, "prices.txt"), "utf8")).toContain("=======\n8\n");
  });

  it("has none of its files named where the trunk shows marks, also when the link of its workspace is gone by then", async () => {
    const path = await sealFiles({ "prices.txt": "8\n" });
    await moveTrunk("prices.txt", "<<<<<<< how a clash looks\n");
    await workspaces.replant(project, stream);
    watchBefore('case "$*" in *"merge-base --is-ancestor HEAD "*) rm .git ;; esac');
    await workspaces.prepare(project, stream);
    unwatch();

    expect(existsSync(join(path, ".git"))).toBe(false);
    expect(await workspaces.marksLeft(project, stream)).toEqual([]);
  });
});

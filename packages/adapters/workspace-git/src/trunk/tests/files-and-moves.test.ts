import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { type CommitId, CommitIdSchema } from "@boros/kernel";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { GitWorkspaces } from "../../git-workspaces.ts";
import { gitOutput, gitOutputWithFilesAllowed } from "../../shared/git.ts";
import { commitAt, createRemote, createRepository, pushedElsewhere } from "../../testing/index.ts";

const root = mkdtempSync(join(tmpdir(), "boros-files-and-moves-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const NOWHERE = CommitIdSchema.parse("a".repeat(40));

let cases = 0;
let folder: string;
let project: ProjectConfig;
let workspaces: GitWorkspaces;

beforeEach(() => {
  folder = join(root, `case-${++cases}`);
  workspaces = new GitWorkspaces(join(folder, "workspaces"));
});

async function createProject(files: Record<string, string>): Promise<CommitId> {
  const repository = await createRepository(folder, files);
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
  return CommitIdSchema.parse(await commitAt(repository, "refs/heads/main"));
}

async function cloneProject(): Promise<string> {
  const copy = join(folder, "copy");
  mkdirSync(copy);
  await gitOutputWithFilesAllowed(copy, ["clone", "--quiet", project.repository, "."]);
  return copy;
}

function moveInCopy(copy: string, from: string, to: string): void {
  mkdirSync(dirname(join(copy, to)), { recursive: true });
  renameSync(join(copy, from), join(copy, to));
}

async function commitCopy(copy: string, title = "Move files"): Promise<void> {
  await gitOutput(copy, ["add", "--all"]);
  await gitOutput(copy, ["commit", "--quiet", "--message", title]);
}

async function putCopyOnTrunk(copy: string): Promise<CommitId> {
  await gitOutputWithFilesAllowed(copy, ["push", "--quiet", "origin", "HEAD:refs/heads/main"]);
  return CommitIdSchema.parse(await commitAt(copy, "HEAD"));
}

describe("the paths of the trunk", () => {
  it("come back as they are, with spaces, quotes, line ends and letters outside ASCII", async () => {
    const names = [
      "\n starts and ends blank \n",
      " a space",
      'a "quote" and a \\',
      "a\ttab",
      "two\nlines",
      "façade 日本 🗺",
    ];
    const content = (name: string) => `the file ${JSON.stringify(name)}\n`;
    const start = await createProject(Object.fromEntries(names.map((name) => [name, content(name)])));
    const copy = await cloneProject();
    for (const name of names) moveInCopy(copy, name, `moved/${name}`);
    await commitCopy(copy);
    const moved = await putCopyOnTrunk(copy);

    const { paths } = await workspaces.listFilesOfTrunk(project, start);
    expect(paths.toSorted()).toEqual(names.toSorted());
    const now = await workspaces.listFilesOfTrunk(project);
    expect(now.paths.toSorted()).toEqual(names.map((name) => `moved/${name}`).toSorted());
    const moves = await workspaces.listMovesOldestFirst(project, moved);
    expect(moves).toHaveLength(names.length);
    expect(moves).toEqual(expect.arrayContaining(names.map((name) => ({ from: name, to: `moved/${name}` }))));
  });

  it("are those of the copy, with no word to a remote that is ahead or cannot be reached", async () => {
    const start = await createProject({ "README.md": "A shop.\n" });
    const remote = await createRemote(folder, project.repository);
    await pushedElsewhere(folder, remote, "new.txt", "a page\n");
    const before = await gitOutput(project.repository, ["for-each-ref"]);

    for (const url of [remote, join(folder, "nowhere.git")]) {
      const kept = ProjectConfigSchema.parse({ ...project, remote: { url } });
      expect(await workspaces.listFilesOfTrunk(kept)).toEqual({ commit: start, paths: ["README.md"] });
      expect(await workspaces.listMovesOldestFirst(kept, start)).toEqual([]);
    }
    expect(await gitOutput(project.repository, ["for-each-ref"])).toBe(before);
  });

  it("are a failure with what git said when git fails, and never an empty answer", async () => {
    await createProject({ "README.md": "A shop.\n" });
    const { repository } = project;
    const withoutTrunk = ProjectConfigSchema.parse({ ...project, trunk: "gone" });

    await expect(workspaces.listFilesOfTrunk(withoutTrunk)).rejects.toThrow(
      /^git rev-parse refs\/heads\/gone failed in [^\n]+: [\s\S]*fatal: /,
    );
    await expect(workspaces.listFilesOfTrunk(project, NOWHERE)).rejects.toThrow(
      `git ls-tree -r -z ${NOWHERE} failed in ${repository}: fatal: `,
    );
    await expect(workspaces.listMovesOldestFirst(project, NOWHERE)).rejects.toThrow(
      new RegExp(`^git log [^\\n]+ ${NOWHERE} failed in ${repository}: fatal: `),
    );
  });
});

describe("the moves in the history of the trunk", () => {
  it("hold one that came in by a merge, once and in its place among the others", async () => {
    await createProject({ "maps.txt": "a map\n", "prices.txt": "10\n", "README.md": "A shop.\n" });
    const copy = await cloneProject();
    await gitOutput(copy, ["switch", "--quiet", "--create", "side"]);
    moveInCopy(copy, "maps.txt", "halfway/maps.txt");
    await commitCopy(copy);
    moveInCopy(copy, "halfway/maps.txt", "docs/maps.txt");
    await commitCopy(copy);
    await gitOutput(copy, ["switch", "--quiet", "main"]);
    moveInCopy(copy, "prices.txt", "shop/prices.txt");
    await commitCopy(copy);
    await gitOutput(copy, ["merge", "--quiet", "--no-ff", "--message", "Take the side", "side"]);
    moveInCopy(copy, "docs/maps.txt", "atlas.txt");
    await commitCopy(copy);

    expect(await workspaces.listMovesOldestFirst(project, await putCopyOnTrunk(copy))).toEqual([
      { from: "prices.txt", to: "shop/prices.txt" },
      { from: "maps.txt", to: "docs/maps.txt" },
      { from: "docs/maps.txt", to: "atlas.txt" },
    ]);
  });

  it("are all there when one commit moved and changed more files than the limit of git on renames", async () => {
    const numbers = [1, 2, 3];
    const content = (number: number) => `page ${number}\nof the book ${number}\nkept at ${number}\n`;
    await createProject(Object.fromEntries(numbers.map((number) => [`old/${number}.txt`, content(number)])));
    const copy = await cloneProject();
    for (const number of numbers) {
      moveInCopy(copy, `old/${number}.txt`, `new/page-${number}.txt`);
      writeFileSync(join(copy, `new/page-${number}.txt`), `${content(number)}more\n`);
    }
    await commitCopy(copy);
    const moved = await putCopyOnTrunk(copy);
    await gitOutput(project.repository, ["config", "diff.renameLimit", "1"]);

    expect(await workspaces.listMovesOldestFirst(project, moved)).toEqual([
      { from: "old/1.txt", to: "new/page-1.txt" },
      { from: "old/2.txt", to: "new/page-2.txt" },
      { from: "old/3.txt", to: "new/page-3.txt" },
    ]);
  });

  it("are not mistaken for a title or a new file that ends like the mark git gives a move", async () => {
    await createProject({ "prices.txt": "10\n" });
    const copy = await cloneProject();
    moveInCopy(copy, "prices.txt", "shop/prices.txt");
    await commitCopy(copy, "Move the prices as in the plan R2");
    writeFileSync(join(copy, "plan-R2"), "a plan\n");
    writeFileSync(join(copy, "rooms.txt"), "a list of rooms\n");
    await commitCopy(copy, "Add a plan");
    const tip = await putCopyOnTrunk(copy);

    const moves = [{ from: "prices.txt", to: "shop/prices.txt" }];
    expect(await workspaces.listMovesOldestFirst(project, tip)).toEqual(moves);
    await gitOutput(project.repository, ["config", "format.pretty", "oneline"]);
    expect(await workspaces.listMovesOldestFirst(project, tip)).toEqual(moves);
  });

  it("are recognized also when the settings of the repository say to recognize none", async () => {
    await createProject({ "prices.txt": "10\n" });
    const copy = await cloneProject();
    moveInCopy(copy, "prices.txt", "shop/prices.txt");
    await commitCopy(copy);
    const moved = await putCopyOnTrunk(copy);
    await gitOutput(project.repository, ["config", "diff.renames", "false"]);

    const moves = [{ from: "prices.txt", to: "shop/prices.txt" }];
    expect(await workspaces.listMovesOldestFirst(project, moved)).toEqual(moves);
  });
});

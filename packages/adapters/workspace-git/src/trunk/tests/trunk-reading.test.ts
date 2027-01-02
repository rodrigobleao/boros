import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema, type Troubles } from "@boros/application";
import { type CommitId, CommitIdSchema } from "@boros/kernel";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GitWorkspaces } from "../../git-workspaces.ts";
import { gitOutput, gitOutputWithFilesAllowed } from "../../shared/git.ts";
import { expectOrderFailsWhenCut, whileGitFailsAt } from "../../testing/cut-git.ts";
import { commitAt, createRemote, createRepository, pushedElsewhere } from "../../testing/index.ts";
import { REBASE_RETRIES } from "../rebase.ts";

vi.mock("node:child_process", async (actual) => ({
  ...(await actual<object>()),
  execFile: (await import("../../testing/played-git.ts")).execFile,
}));

const root = mkdtempSync(join(tmpdir(), "boros-trunk-reading-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const BLANK_ENDS = "\uFEFF\n \t10\n\n  20 \n\n";
const NOWHERE = "a".repeat(40);

let cases = 0;
let folder: string;
let remote: string;
let project: ProjectConfig;
let alone: ProjectConfig;
let lost: ProjectConfig;
let workspaces: GitWorkspaces;
let start: CommitId;

beforeEach(async () => {
  folder = join(root, `case-${++cases}`);
  const repository = await createRepository(folder, {
    "README.md": "A shop.\n",
    "blank.txt": BLANK_ENDS,
    "empty.txt": "",
    "docs/prices.txt": "10",
    "prices.txt": "20\n",
    ":prices.txt": "30\n",
  });
  remote = await createRemote(folder, repository);
  const kept = { id: "shop", organization: "acme", repository };
  project = ProjectConfigSchema.parse({ ...kept, remote: { url: remote } });
  alone = ProjectConfigSchema.parse(kept);
  lost = ProjectConfigSchema.parse({ ...kept, remote: { url: join(folder, "nowhere.git") } });
  workspaces = new GitWorkspaces(join(folder, "workspaces"));
  start = CommitIdSchema.parse(await commitAt(repository, "refs/heads/main"));
});

async function pushReadme(content: string): Promise<CommitId> {
  return CommitIdSchema.parse(await pushedElsewhere(folder, remote, "README.md", content));
}

describe("the head of the trunk", () => {
  it("is the trunk of the project itself when it names no remote, whatever someone pushed elsewhere", async () => {
    await pushReadme("Another shop.\n");

    expect(await workspaces.trunkHead(alone)).toBe(start);
    expect(await workspaces.trunkFile(alone, "README.md")).toBe("A shop.\n");
    expect(await workspaces.trunkFile(alone, "README.md", start)).toBe("A shop.\n");
  });

  it("fails when the remote cannot be read, after it asked again as it was told to", async () => {
    const made: number[] = [];
    const counted = { pausesMs: [7, 9], pause: async (ms: number) => void made.push(ms) };
    const patient = new GitWorkspaces(join(folder, "workspaces"), REBASE_RETRIES, counted);

    await expect(patient.trunkHead(lost)).rejects.toThrow(
      /^The branch main of the remote could not be read\. Git said: [\s\S]+$/,
    );
    expect(made).toEqual([7, 9]);
  });

  it("follows a remote that was moved back, and tells it as a momentary trouble of the project", async () => {
    const told: string[] = [];
    const troubles: Troubles = { tell: ({ kind, about }, wrong) => told.push(kind, about, ...wrong) };
    const telling = new GitWorkspaces(join(folder, "workspaces"), undefined, undefined, undefined, troubles);
    const theirs = await pushReadme("Another shop.\n");
    expect(await telling.trunkHead(project)).toBe(theirs);
    expect(told).toEqual([]);
    await gitOutput(remote, ["update-ref", "refs/heads/main", start]);

    expect(await telling.trunkHead(project)).toBe(start);
    expect(told).toEqual([
      "momentary",
      "the remote of the project shop",
      `The branch main of the remote was moved back, behind where boros knew it to be: the trunk main of boros was at ${theirs} and follows it to ${start} now, and sends nothing there.`,
    ]);
  });

  it("is read in its turn: after the reading of the same repository that began before it", async () => {
    const ended: string[] = [];
    let second: Promise<unknown> = Promise.resolve();
    const pause = async () => {
      second = patient.trunkHead(alone).then(() => ended.push("second"));
      for (let reads = 0; reads < 3; reads++) await patient.trunkFile(alone, "README.md");
    };
    const patient = new GitWorkspaces(join(folder, "workspaces"), REBASE_RETRIES, { pausesMs: [0], pause });

    await patient.trunkHead(lost).catch(() => ended.push("first"));
    await second;
    expect(ended).toEqual(["first", "second"]);
  });
});

describe("a commit that is named by the start of its id", () => {
  it("is found on the trunk from seven characters on, and not under another name of git", async () => {
    const named = (name: string) => workspaces.findCommitOnTrunk(alone, name, start);
    expect(await named(start.slice(0, 7))).toBe(start);
    expect(await named(start.slice(0, 12))).toBe(start);
    for (const name of [start.slice(0, 6), `${start}0`, start.toUpperCase(), "main", "HEAD", "-h"]) {
      expect(await named(name)).toBeUndefined();
    }
    const blob = await gitOutput(alone.repository, ["rev-parse", `${start}:README.md`]);
    expect(await named(blob)).toBeUndefined();
  });

  it("is the commit that a tag names, when the id is the one of the tag", async () => {
    await gitOutput(alone.repository, ["tag", "--annotate", "--message", "Sold.", "sold", start]);
    const tag = await gitOutput(alone.repository, ["rev-parse", "sold"]);
    expect(tag).not.toBe(start);
    expect(await workspaces.findCommitOnTrunk(alone, tag, start)).toBe(start);
  });
});

describe("a commit asked of the history of the trunk, when the limit of git cuts the answer", () => {
  const find = () => workspaces.findCommitOnTrunk(alone, start.slice(0, 7), start);
  const listPaths = () => workspaces.listPathsChangedOnTrunk(alone, start, start);

  it.each([
    ["its name", () => `rev-parse ${start.slice(0, 7)}^{commit}`, find],
    ["whether it is there", () => `merge-base --is-ancestor ${start} ${start}`, listPaths],
  ])("is not said to be missing from it: %s", async (_what, wordsOf, ask) => {
    const words = wordsOf();
    await expectOrderFailsWhenCut(alone.repository, { words, folder: alone.repository }, ask);
    expect(await whileGitFailsAt<unknown>(words, ask)).toBeUndefined();
    expect(await ask()).toBeDefined();
  });
});

describe("a file as the trunk has it", () => {
  it("is read from the copy, which stays where it is until the head of the trunk is asked", async () => {
    const theirs = await pushReadme("Another shop.\n");

    expect(await workspaces.trunkFile(project, "README.md")).toBe("A shop.\n");
    expect(await workspaces.trunkFile(project, "README.md")).toBe("A shop.\n");
    expect(await commitAt(project.repository, "refs/heads/main")).toBe(start);
    await expect(workspaces.trunkFile(project, "README.md", theirs)).rejects.toThrow(/^git ls-tree /);

    expect(await workspaces.trunkHead(project)).toBe(theirs);
    expect(await workspaces.trunkFile(project, "README.md", theirs)).toBe("Another shop.\n");
    expect(await workspaces.trunkFile(project, "README.md")).toBe("Another shop.\n");
    expect(await workspaces.trunkFile(project, "README.md", start)).toBe("A shop.\n");
  });

  it("is a failure, and not a file that is missing, at a commit the repository does not hold", async () => {
    const unknown = CommitIdSchema.parse(NOWHERE);
    await expect(workspaces.trunkFile(alone, "nothing.txt", unknown)).rejects.toThrow(/^git ls-tree /);
  });

  it("answers the text exactly as the commit holds it, blank ends and all", async () => {
    expect(await workspaces.trunkFile(alone, "blank.txt")).toBe(BLANK_ENDS);
    expect(await workspaces.trunkFile(alone, "empty.txt")).toBe("");
    expect(await workspaces.trunkFile(alone, "docs/prices.txt")).toBe("10");
  });

  it("is found by its whole name, also when git would read a pattern in it", async () => {
    expect(await workspaces.trunkFile(alone, ":prices.txt")).toBe("30\n");
    expect(await workspaces.trunkFile(alone, "*.txt")).toBeUndefined();
  });

  it.each([
    "nothing.txt",
    "docs",
    "docs/",
    "",
    ".",
    "./README.md",
    "../README.md",
    "docs/../../x",
    "/README.md",
  ])("is nothing where the commit has no file of that name: '%s'", async (path) => {
    expect(await workspaces.trunkFile(alone, path)).toBeUndefined();
    expect(await workspaces.trunkFile(alone, path, start)).toBeUndefined();
  });

  it("is a program too, and never a link, which only names another place", async () => {
    const copy = join(folder, "linking");
    mkdirSync(copy);
    await gitOutputWithFilesAllowed(copy, ["clone", "--quiet", alone.repository, "."]);
    chmodSync(join(copy, "prices.txt"), 0o755);
    symlinkSync("README.md", join(copy, "link.md"));
    await gitOutput(copy, ["add", "--all"]);
    await gitOutput(copy, ["commit", "--quiet", "--message", "Add a link"]);
    await gitOutputWithFilesAllowed(copy, ["push", "--quiet", "origin", "HEAD:refs/heads/main"]);

    expect(await workspaces.trunkFile(alone, "prices.txt")).toBe("20\n");
    expect(await workspaces.trunkFile(alone, "link.md")).toBeUndefined();
  });
});

describe("the last changes of the trunk", () => {
  it("are of the trunk that the project names, and not of the usual branch of its repository", async () => {
    const copy = join(folder, "elsewhere");
    mkdirSync(copy);
    await gitOutputWithFilesAllowed(copy, ["clone", "--quiet", alone.repository, "."]);
    await gitOutput(copy, ["rm", "--quiet", "empty.txt"]);
    await gitOutput(copy, ["commit", "--quiet", "--message", "Take the empty file away"]);
    await gitOutputWithFilesAllowed(copy, ["push", "--quiet", "origin", "HEAD:refs/heads/develop"]);

    const developed = ProjectConfigSchema.parse({ ...alone, trunk: "develop" });
    expect(await workspaces.listPathsOfLastChangesOnTrunk(developed, 1)).toEqual([["empty.txt"]]);
  });

  it("are what each commit of its own line brought: a merge whole, a rename as two files, and nothing for an empty one", async () => {
    const copy = join(folder, "changing");
    mkdirSync(copy);
    const inCopy = (...args: string[]) => gitOutputWithFilesAllowed(copy, args);
    await inCopy("clone", "--quiet", alone.repository, ".");
    await inCopy("checkout", "--quiet", "-b", "beside");
    await inCopy("mv", "docs/prices.txt", "docs/préços.txt");
    await inCopy("commit", "--quiet", "--message", "Rename the prices");
    await inCopy("rm", "--quiet", "empty.txt");
    await inCopy("commit", "--quiet", "--message", "Take the empty file away");
    await inCopy("checkout", "--quiet", "main");
    await inCopy("commit", "--quiet", "--allow-empty", "--message", "Change nothing");
    await inCopy("merge", "--quiet", "--no-ff", "--message", "Merge beside", "beside");
    await inCopy("push", "--quiet", "origin", "HEAD:refs/heads/main");

    const changes = await workspaces.listPathsOfLastChangesOnTrunk(alone, 2);
    expect(changes.map((paths) => paths.map((path) => path.normalize("NFC")).sort())).toEqual([
      ["docs/prices.txt", "docs/préços.txt", "empty.txt"],
      [],
    ]);
  });
});

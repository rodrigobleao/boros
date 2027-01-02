import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { type CommitId, CommitIdSchema, EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GitWorkspaces } from "../git-workspaces.ts";
import { gitOutput } from "../shared/git.ts";
import { commitAt, createRepository, watchingGit } from "../testing/index.ts";
import { locked } from "../testing/left-at-work.ts";
import { NOTHING_LEFT, streamsLeftIn } from "../testing/left-of-streams.ts";

vi.setConfig({ testTimeout: 60_000 });

const root = mkdtempSync(join(tmpdir(), "boros-discard-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const first = StreamIdSchema.parse("stream-1");
const label = { ask: 1, step: 0, attempt: 1, title: "Add a file" };
const BRANCH = "refs/heads/boros/stream-1";
const EVERY_NAME = [
  "refs/boros/candidate/boros/stream-1",
  "refs/boros/joined/boros/stream-1",
  "refs/boros/own-work/boros/stream-1",
  "refs/boros/passed/boros/stream-1",
  "refs/boros/replanted/boros/stream-1",
  "refs/boros/sealed/boros/stream-1",
  "refs/boros/shelved/boros/stream-1",
  BRANCH,
];

let cases = 0;
let folder: string;
let repository: string;
let project: ProjectConfig;
let path: string;
let registration: string;
let unwatch = () => {};

function nextBoros(): GitWorkspaces {
  return new GitWorkspaces(join(folder, "workspaces"));
}

beforeEach(async () => {
  folder = join(root, `case-${++cases}`);
  repository = await createRepository(folder, { "README.md": "A shop.\n" });
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
  path = join(folder, "workspaces", first);
  registration = join(repository, "worktrees", first);
});

afterEach(() => unwatch());

function everythingLeft() {
  return streamsLeftIn(join(folder, "workspaces"), repository);
}

async function putOnOtherAndBack(boros: GitWorkspaces, verified: CommitId): Promise<void> {
  const start = ["refs/heads/main^{tree}", "-p", "refs/heads/main", "-m", "Work of another stream"];
  const commit = CommitIdSchema.parse(await gitOutput(repository, ["commit-tree", ...start]));
  await boros.putOwnCommitsOnTopOf(project, first, verified, { kind: "commit", commit });
  await boros.takeBackToOwnCommits(project, first);
}

async function leaveEverythingOfStream(): Promise<void> {
  const boros = nextBoros();
  await boros.prepare(project, first);
  writeFileSync(join(path, "model.txt"), "a book\n");
  await boros.seal(project, first, label);
  await putOnOtherAndBack(boros, await boros.seal(project, first, { ...label, ask: 2, step: 1 }));
  await boros.replant(project, first);
  const { commit } = await boros.candidate(project, first, EffectIdSchema.parse("round-1"));
  await boros.export(project, first, commit);
  await boros.keepFilesPassedByRemoteChecks(project, first, commit);
  await gitOutput(repository, ["update-ref", "refs/boros/shelved/boros/stream-1", commit]);
  await gitOutput(repository, ["update-ref", "refs/boros/joined/boros/stream-1", commit]);
}

describe("a stream that is discarded with everything a stream can have", () => {
  it("leaves no folder, no copy, no patch, no worktree, no branch and no name, and the trunk where it was", async () => {
    const trunk = await commitAt(repository, "refs/heads/main");
    await leaveEverythingOfStream();
    expect(await everythingLeft()).toEqual({
      folders: [first],
      exports: [first, `${first}.patch`],
      registrations: [first],
      names: [...EVERY_NAME, "refs/heads/main"],
    });

    await nextBoros().discard(project, first);
    expect(await everythingLeft()).toEqual(NOTHING_LEFT);
    expect(await gitOutput(repository, ["worktree", "list"])).not.toContain(first);
    expect(await commitAt(repository, "refs/heads/main")).toBe(trunk);
  });

  it("keeps the names of the commits that its reviews read", async () => {
    const boros = nextBoros();
    const reviewed = CommitIdSchema.parse(await commitAt(repository, "refs/heads/main"));
    await boros.clearAndKeepReviewed(project, first, reviewed);

    await boros.discard(project, first);
    expect((await everythingLeft()).names).toEqual([`refs/boros/reviewed/${reviewed}`, "refs/heads/main"]);
  });
});

function removeOnlyFolder(): void {
  rmSync(path, { recursive: true });
}

function removeEveryFolderOfWorkspaces(): void {
  rmSync(join(folder, "workspaces"), { recursive: true });
}

function removeOnlyRegistration(): void {
  rmSync(registration, { recursive: true });
}

function removeFolderAndPartOfRegistration(): void {
  removeOnlyFolder();
  rmSync(join(registration, "gitdir"));
}

function removeFolderAndEmptyRegistration(): void {
  removeOnlyFolder();
  writeFileSync(join(registration, "gitdir"), "\n");
}

function lockRegistrationAsUnfinished(): void {
  removeOnlyFolder();
  writeFileSync(join(registration, "locked"), "initializing");
}

async function removeOnlyBranch(): Promise<void> {
  await gitOutput(repository, ["update-ref", "-d", BRANCH]);
}

function leaveFilesHalfWritten(): void {
  for (const suffix of ["index", "index.lock", "patch.draft"]) {
    writeFileSync(join(folder, "workspaces", ".exports", `${first}.${suffix}`), "");
  }
}

function lockEveryNameAndWorkspace(): void {
  const names = [...EVERY_NAME, "packed-refs"].map((name) => join(repository, `${name}.lock`));
  locked([...names, join(registration, "index.lock")]);
}

function lockEveryNameWithoutWorkspace(): void {
  removeOnlyFolder();
  removeOnlyRegistration();
  locked(EVERY_NAME.map((name) => join(repository, `${name}.lock`)));
}

describe("a stream of which a boros that died left only a part", () => {
  it.each([
    ["no folder", removeOnlyFolder],
    ["no folder of any workspace", removeEveryFolderOfWorkspaces],
    ["a folder that is no worktree", removeOnlyRegistration],
    ["half the data of its worktree", removeFolderAndPartOfRegistration],
    ["data of its worktree that says nothing", removeFolderAndEmptyRegistration],
    ["a worktree that git was still making", lockRegistrationAsUnfinished],
    ["no branch", removeOnlyBranch],
    ["a copy and a patch half written", leaveFilesHalfWritten],
    ["a lock on its index, on each of its names and on the packed names", lockEveryNameAndWorkspace],
    ["a lock on each of its names and no workspace", lockEveryNameWithoutWorkspace],
  ])("is discarded whole when it has %s, and starts again from the trunk", async (_part, leavePart) => {
    await leaveEverythingOfStream();
    await leavePart();
    const boros = nextBoros();

    await boros.discard(project, first);
    expect(await everythingLeft()).toEqual(NOTHING_LEFT);
    await boros.discard(project, first);
    expect(await everythingLeft()).toEqual(NOTHING_LEFT);

    await boros.prepare(project, first);
    expect(await commitAt(repository, BRANCH)).toBe(await commitAt(repository, "refs/heads/main"));
    expect(readFileSync(join(path, "README.md"), "utf8")).toBe("A shop.\n");
  });

  it("fails and says which names are left when git could not take them away, and is discarded by the next order", async () => {
    await leaveEverythingOfStream();
    const boros = nextBoros();
    unwatch = watchingGit(join(folder, "watching"), {
      before: `case "$*" in *"update-ref -d ${BRANCH}"|*"update-ref -d refs/boros/sealed/"*) exit 128 ;; esac`,
    });
    await expect(boros.discard(project, first)).rejects.toThrow(
      new Error(
        `The repository ${repository} still keeps refs/boros/sealed/boros/stream-1, ${BRANCH} of a stream that was discarded: another git may hold its names. Give the order again.`,
      ),
    );
    unwatch();

    await boros.discard(project, first);
    expect(await everythingLeft()).toEqual(NOTHING_LEFT);
  });
});

describe("a stream whose workspace holds a folder nobody may write in", () => {
  it("is discarded with it", async () => {
    const boros = nextBoros();
    await boros.prepare(project, first);
    const store = join(path, "node_modules", "store");
    mkdirSync(store, { recursive: true });
    writeFileSync(join(store, "kept.txt"), "read only\n");
    chmodSync(store, 0o555);

    await boros.discard(project, first);
    expect(await everythingLeft()).toEqual(NOTHING_LEFT);
  });
});

describe("a repository whose data cannot be read", () => {
  it.each([
    ["the list of its worktrees", () => join(repository, "worktrees")],
    ["the data of the worktree", () => join(registration, "gitdir")],
  ])("fails the order for %s, and nothing is removed until it can be read", async (_name, place) => {
    await leaveEverythingOfStream();
    const boros = nextBoros();
    const before = await everythingLeft();
    chmodSync(place(), 0o000);
    try {
      await expect(boros.discard(project, first)).rejects.toMatchObject({ code: "EACCES" });
    } finally {
      chmodSync(place(), 0o700);
    }
    expect(await everythingLeft()).toEqual(before);

    await boros.discard(project, first);
    expect(await everythingLeft()).toEqual(NOTHING_LEFT);
  });
});

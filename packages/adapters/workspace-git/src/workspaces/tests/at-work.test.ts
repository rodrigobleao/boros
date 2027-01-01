import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { type CommitId, EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GitWorkspaces } from "../../git-workspaces.ts";
import { commitAt, createRemote, createRepository, watchingGit } from "../../testing/index.ts";
import { AT_WORK, gone, locked, onRecord } from "../../testing/left-at-work.ts";
import type { Retries } from "../../trunk/rebase.ts";

/** Each of these tests runs a real git a few dozen times, beside the whole suite. */
vi.setConfig({ testTimeout: 60_000 });

const root = mkdtempSync(join(tmpdir(), "boros-at-work-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const first = StreamIdSchema.parse("stream-1");
const second = StreamIdSchema.parse("stream-2");
const third = StreamIdSchema.parse("stream-3");
const label = { ask: 1, step: 0, attempt: 1, title: "Add a file" };
const round = EffectIdSchema.parse("round-1");

let cases = 0;
let folder: string;
let project: ProjectConfig;
/** The boros that worked first, and is taken to have died. */
let dead: GitWorkspaces;
/** The data of the workspace of the second stream, as boros names it. */
let data: string;
/** The commit that the second stream sealed, which the trunk then left behind. */
let sealed: CommitId;
/** The processes that a test started. Each is ended after the test, however it went. */
let started: ChildProcess[];
/** The waits that were made for a git to end, and what each of them waits for. */
let waited: number[];
let until: Promise<unknown>;
let unwatch = () => {};

/** The boros that takes the place of the dead one. Its waits take no time but the one a test gives them. */
function next(): GitWorkspaces {
  const waits: Retries = {
    pausesMs: [20, 100],
    pause: async (ms) => {
      waited.push(ms);
      await until;
    },
  };
  return new GitWorkspaces(join(folder, "workspaces"), undefined, undefined, waits);
}

beforeEach(async () => {
  folder = join(root, `case-${++cases}`);
  const repository = await createRepository(folder, { "README.md": "A shop.\n", "prices.txt": "10\n" });
  const remote = await createRemote(folder, repository);
  project = ProjectConfigSchema.parse({
    id: "shop",
    organization: "acme",
    repository,
    remote: { url: remote },
  });
  dead = new GitWorkspaces(join(folder, "workspaces"));
  data = join(repository, "worktrees", second);
  started = [];
  waited = [];
  until = Promise.resolve();
  const work = async (stream: typeof first, name: string) => {
    const { path } = await dead.prepare(project, stream);
    writeFileSync(join(path, name), "text\n");
    return dead.seal(project, stream, label);
  };
  sealed = await work(second, "endpoint.txt");
  const trunk = await work(first, "model.txt");
  await dead.integrate(project, first, trunk);
});

afterEach(() => {
  vi.restoreAllMocks();
  unwatch();
  for (const child of started) child.kill("SIGKILL");
});

/** Starts a program that goes on until it is ended, and answers it once the system knows it. */
async function running(program: string, args: string[]): Promise<ChildProcess> {
  const child = spawn(program, args, { cwd: project.repository, stdio: ["pipe", "ignore", "ignore"] });
  started.push(child);
  await once(child, "spawn");
  return child;
}

/** A real git that stays at work: it waits for what nobody sends it. */
function gitAtWork(): Promise<ChildProcess> {
  return running("git", ["cat-file", "--batch"]);
}

/** Puts a program before git that writes down every git that is asked for while a file is there. */
function watchingBeside(record: string): string {
  const beside = join(folder, "beside.txt");
  unwatch = watchingGit(join(folder, "watching"), {
    before: `[ -e '${record}' ] && echo "$5 $6" >> '${beside}'`,
  });
  return beside;
}

const inAWorkspace = {
  prepare: (boros: GitWorkspaces) => boros.prepare(project, second),
  "clear after a review": (boros: GitWorkspaces) => boros.clearAndKeepReviewed(project, second, sealed),
  reopen: (boros: GitWorkspaces) => boros.reopen(project, second),
  replant: (boros: GitWorkspaces) => boros.replant(project, second),
  "marks left": (boros: GitWorkspaces) => boros.marksLeft(project, second),
  locate: (boros: GitWorkspaces) => boros.locate(project, second),
  "the commit of the trunk under it": (boros: GitWorkspaces) => boros.trunkCommitUnder(project, second),
  candidate: (boros: GitWorkspaces) => boros.candidate(project, second, round),
  "kept candidate": (boros: GitWorkspaces) => boros.keptCandidate(project, second),
  "renew candidate": (boros: GitWorkspaces) => boros.renewCandidate(project, second, round),
  "the added lines": (boros: GitWorkspaces) => boros.added(project, second, sealed),
  export: (boros: GitWorkspaces) => boros.export(project, second, sealed),
  seal: (boros: GitWorkspaces) => boros.seal(project, second, label),
  "the paths of a step": (boros: GitWorkspaces) => boros.pathsChangedBySeal(project, second, 1),
  tracked: (boros: GitWorkspaces) => boros.tracked(project, second),
  integrate: (boros: GitWorkspaces) => boros.integrate(project, second, sealed),
};

describe("a git that a dead boros left at work in a workspace", () => {
  it.each(Object.entries(inAWorkspace))(
    "is ended before %s does anything there, and its locks go",
    async (_name, order) => {
      const orphan = await gitAtWork();
      const record = onRecord(data, orphan, await gone());
      const { repository } = project;
      const locks = locked([
        join(data, "index.lock"),
        join(data, "HEAD.lock"),
        join(data, "candidate.index.lock"),
        join(repository, "refs", "heads", "boros", `${second}.lock`),
        join(repository, "refs", "boros", "candidate", "boros", `${second}.lock`),
        join(repository, "refs", "boros", "sealed", "boros", `${second}.lock`),
        join(repository, "refs", "boros", "replanted", "boros", `${second}.lock`),
        join(repository, "refs", "boros", "shelved", "boros", `${second}.lock`),
        join(repository, "refs", "boros", "passed", "boros", `${second}.lock`),
      ]);
      const beside = watchingBeside(record);
      const ended = once(orphan, "exit");
      until = ended;

      await order(next());
      // Ended by the signal that nothing puts off, and waited for once: it was gone by then.
      expect(await ended).toEqual([null, "SIGKILL"]);
      expect(waited).toEqual([20]);
      expect(existsSync(beside)).toBe(false);
      expect(readdirSync(join(data, AT_WORK))).toEqual([]);
      expect(locks.filter((lock) => existsSync(lock))).toEqual([]);
    },
  );

  it("is left alone when the boros that started it is still there, and so is what is no git", async () => {
    const mine = await gitAtWork();
    const mineOnRecord = onRecord(data, mine, process.pid);
    // The number of a git of the dead boros, which the system has given to another program since.
    const other = await running("sleep", ["60"]);
    const otherOnRecord = onRecord(data, other, await gone());
    const nobody = join(data, AT_WORK, `${await gone()}.${await gone()}`);
    writeFileSync(nobody, "");

    await next().prepare(project, second);
    expect(waited).toEqual([]);
    expect([mine.exitCode, mine.signalCode, other.exitCode, other.signalCode]).toEqual([
      null,
      null,
      null,
      null,
    ]);
    expect([mineOnRecord, otherOnRecord, nobody].filter((file) => existsSync(file))).toEqual([mineOnRecord]);
  });

  it("fails the order when it does not end, and is ended by the next order that comes", async () => {
    const orphan = await gitAtWork();
    const record = onRecord(data, orphan, await gone());
    const kill = process.kill.bind(process);
    // A signal that does not take: the git stays, as one that is held in a call of the system does.
    vi.spyOn(process, "kill").mockImplementation((pid, signal) => signal === "SIGKILL" || kill(pid, signal));
    const boros = next();

    await expect(boros.prepare(project, second)).rejects.toThrow(
      `A git that an earlier boros left at work in ${data} could not be ended: process ${orphan.pid}.`,
    );
    expect(waited).toEqual([20, 100]);
    expect([orphan.signalCode, existsSync(record)]).toEqual([null, true]);

    vi.restoreAllMocks();
    until = once(orphan, "exit");
    await boros.prepare(project, second);
    expect([orphan.signalCode, existsSync(record)]).toEqual(["SIGKILL", false]);
  });
});

const inARepository = {
  "the first workspace of a stream": (boros: GitWorkspaces) => boros.prepare(project, third),
  seal: (boros: GitWorkspaces) => boros.seal(project, second, label),
  changes: (boros: GitWorkspaces) => boros.changes(project, second, sealed),
  streamHead: (boros: GitWorkspaces) => boros.streamHead(project, second),
  onTrunk: (boros: GitWorkspaces) => boros.onTrunk(project, second, sealed),
  "looking for the round that the remote holds": (boros: GitWorkspaces) =>
    boros.findOfferedRound(project, second, sealed),
  "the steps that wrote refused lines": (boros: GitWorkspaces) =>
    boros.stepsThatWroteLines(project, second, sealed, [{ path: "endpoint.txt", line: 1 }]),
  "comparing with the files that passed": (boros: GitWorkspaces) =>
    boros.hasFilesPassedByRemoteChecks(project, second, sealed),
  "keeping the files that passed": (boros: GitWorkspaces) =>
    boros.keepFilesPassedByRemoteChecks(project, second, sealed),
  trunkHead: (boros: GitWorkspaces) => boros.trunkHead(project),
  trunkFile: (boros: GitWorkspaces) => boros.trunkFile(project, "README.md"),
  listFilesOfTrunk: (boros: GitWorkspaces) => boros.listFilesOfTrunk(project),
  listMovesOldestFirst: (boros: GitWorkspaces) => boros.listMovesOldestFirst(project, sealed),
  findCommitOnTrunk: (boros: GitWorkspaces) => boros.findCommitOnTrunk(project, sealed, sealed),
  listPathsChangedOnTrunk: (boros: GitWorkspaces) => boros.listPathsChangedOnTrunk(project, sealed, sealed),
  offer: (boros: GitWorkspaces) => boros.offer(project, second, sealed),
  integrate: (boros: GitWorkspaces) => boros.integrate(project, second, sealed),
  "the shelving of a stream that has no workspace": (boros: GitWorkspaces) => boros.shelve(project, third),
  "the discarding of a stream that has no workspace": (boros: GitWorkspaces) => boros.discard(project, third),
};

describe("a git that a dead boros left at work in a repository", () => {
  it.each(Object.entries(inARepository))(
    "is ended before %s does anything, and its locks go",
    async (_name, order) => {
      const { repository } = project;
      const orphan = await gitAtWork();
      const record = onRecord(repository, orphan, await gone());
      const locks = locked([
        join(repository, "packed-refs.lock"),
        join(repository, "refs", "heads", "main.lock"),
        join(repository, "refs", "boros", "reviewed", `${sealed}.lock`),
      ]);
      const beside = watchingBeside(record);
      const ended = once(orphan, "exit");
      until = ended;

      await order(next());
      expect(await ended).toEqual([null, "SIGKILL"]);
      expect(existsSync(beside)).toBe(false);
      expect(readdirSync(join(repository, AT_WORK))).toEqual([]);
      expect(locks.filter((lock) => existsSync(lock))).toEqual([]);
    },
  );
});

describe("a lock that appears where a boros already works", () => {
  it("is not removed: it is held by a git of that boros, and the order fails as git says", async () => {
    const boros = next();
    const { path } = await boros.prepare(project, second);
    writeFileSync(join(path, "later.txt"), "text\n");
    const [lock = ""] = locked([join(data, "index.lock")]);

    await expect(boros.seal(project, second, { ...label, step: 1 })).rejects.toThrow(/index\.lock/);
    expect(existsSync(lock)).toBe(true);
  });

  it("is not removed by another stream: the lock that an order to enter the trunk holds outlives a seal", async () => {
    const boros = next();
    await boros.prepare(project, second);
    const { path } = await boros.prepare(project, third);
    writeFileSync(join(path, "later.txt"), "text\n");
    const { repository } = project;
    const held = locked([
      join(repository, "packed-refs.lock"),
      join(repository, "refs", "heads", "main.lock"),
    ]);

    await boros.candidate(project, third, round);
    await boros.seal(project, third, label);
    expect(held.filter((lock) => existsSync(lock))).toEqual(held);
  });
});

describe("the workspace of a stream that starts again after it entered the trunk", () => {
  it("is made ready again: its data is new, and a git that works there is on record once more", async () => {
    // The boros that gave the workspace back is the one that makes it again.
    const again = join(project.repository, "worktrees", first);
    expect(existsSync(again)).toBe(false);

    await dead.prepare(project, first);
    expect(readdirSync(join(again, AT_WORK))).toEqual([]);
    expect(await commitAt(project.repository, `refs/heads/boros/${first}`)).toBe(
      await commitAt(project.repository, "refs/heads/main"),
    );
  });
});

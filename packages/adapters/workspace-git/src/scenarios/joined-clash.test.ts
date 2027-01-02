import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { type CommitId, CommitIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GitWorkspaces } from "../git-workspaces.ts";
import { gitOutput } from "../shared/git.ts";
import { commitAt, createRepository, watchingGit } from "../testing/index.ts";
import { NOTHING_LEFT, streamsLeftIn } from "../testing/left-of-streams.ts";
import type { Retries } from "../trunk/rebase.ts";

vi.setConfig({ testTimeout: 120_000 });

const root = mkdtempSync(join(tmpdir(), "boros-joined-clash-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const first = StreamIdSchema.parse("stream-1");
const other = StreamIdSchema.parse("stream-2");
const BRANCH = "refs/heads/boros/stream-1";
const JOINED = "refs/boros/joined/boros/stream-1";
const WISH = { answer: { kind: "joined" }, maxCharsOfPlaces: 1_000 } as const;
const CLASH = { kind: "conflict", clashing: { count: 1, paths: ["prices.txt"] } };
const FILES = { count: 1, paths: ["prices.txt"] };
const ONE_PAUSE: Retries = { pausesMs: [0], pause: async () => {} };

let cases = 0;
let asks = 0;
let folder: string;
let project: ProjectConfig;
let verified: CommitId;
let trunk: CommitId;
let unwatch = () => {};

function nextBoros(retries: Retries = ONE_PAUSE): GitWorkspaces {
  return new GitWorkspaces(join(folder, "workspaces"), retries);
}

async function sealPrices(stream: typeof first, prices: string): Promise<CommitId> {
  const boros = nextBoros();
  const { path } = await boros.reopen(project, stream);
  writeFileSync(join(path, "prices.txt"), prices);
  return boros.seal(project, stream, { ask: ++asks, step: 0, attempt: 1, title: "Change the prices" });
}

beforeEach(async () => {
  folder = join(root, `case-${++cases}`);
  const repository = await createRepository(folder, { "prices.txt": "10\n20\n" });
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
  verified = await sealPrices(first, "10\n25\n");
  trunk = await sealPrices(other, "12\n20\n");
  expect(await nextBoros().integrate(project, other, trunk)).toEqual({ kind: "merged", commit: trunk });
});

afterEach(() => {
  unwatch();
  unwatch = () => {};
});

const askToJoin = (boros = nextBoros()) => boros.putOnTopOfTrunk(project, first, verified, WISH);
const askAsToday = (boros = nextBoros()) => boros.putOnTopOfTrunk(project, first, verified);

async function joinClash(): Promise<CommitId> {
  const outcome = await askToJoin();
  if (outcome.kind !== "joined") throw new Error(`Nothing was joined: ${outcome.kind}.`);
  return outcome.head;
}

async function readStream() {
  const path = join(folder, "workspaces", first);
  return {
    head: await commitAt(project.repository, BRANCH),
    prices: readFileSync(join(path, "prices.txt"), "utf8"),
    status: await gitOutput(path, ["status", "--porcelain", "--branch"]),
  };
}

const AS_VERIFIED = () => ({ head: verified, prices: "10\n25\n", status: "## boros/stream-1" });

function dieOnceGitIsAsked(words: string, when: "before" | "after"): void {
  const dead = join(folder, "dead");
  const die = `case "$*" in *"${words}"*) touch '${dead}' ;; esac`;
  const answerNothingOnceDead = `[ ! -e '${dead}' ] || exit 128`;
  unwatch = watchingGit(
    join(folder, "watching"),
    when === "before"
      ? { before: `${die}\n${answerNothingOnceDead}` }
      : { before: answerNothingOnceDead, after: die },
  );
}

describe("a stream whose clash is joined by a boros that dies", () => {
  it.each([
    { death: "before it kept what it joined", words: `update-ref ${JOINED}`, when: "before", moved: false },
    { death: "before the branch moved", words: `update-ref ${BRANCH}`, when: "before", moved: false },
    { death: "right after the branch moved", words: `update-ref ${BRANCH}`, when: "after", moved: true },
  ] as const)(
    "is answered by the next boros as joined when one died $death",
    async ({ words, when, moved }) => {
      dieOnceGitIsAsked(words, when);
      await expect(askToJoin()).rejects.toThrow();
      unwatch();
      expect((await commitAt(project.repository, BRANCH)) !== verified).toBe(moved);

      const outcome = await askToJoin();
      const { head, ...rest } = await readStream();
      expect(outcome).toStrictEqual({ kind: "joined", head, from: verified, onto: trunk, files: FILES });
      expect(rest).toEqual({ prices: "12\n25\n", status: "## boros/stream-1" });
      expect(await commitAt(project.repository, "refs/heads/main")).toBe(trunk);
    },
  );

  it.each([
    { death: "before the branch moved", when: "before" },
    { death: "right after the branch moved", when: "after" },
  ] as const)(
    "clashes as ever for the next boros that is not asked to join, when one died $death",
    async ({ when }) => {
      dieOnceGitIsAsked(`update-ref ${BRANCH}`, when);
      await expect(askToJoin()).rejects.toThrow();
      unwatch();

      expect(await askAsToday()).toStrictEqual(CLASH);
      expect(await readStream()).toEqual(AS_VERIFIED());
    },
  );

  it.each(["before", "after"] as const)(
    "goes back whole when the boros that took it back died right %s its branch moved",
    async (when) => {
      await joinClash();
      dieOnceGitIsAsked(`update-ref ${BRANCH}`, when);
      await expect(askAsToday()).rejects.toThrow();
      unwatch();

      expect(await askAsToday()).toStrictEqual(CLASH);
      expect(await readStream()).toEqual(AS_VERIFIED());
    },
  );
});

describe("a stream whose branch another git holds while its clash is joined", () => {
  const lockOfBranch = () => join(project.repository, `${BRANCH}.lock`);

  function holdBranchAt(words: string): void {
    unwatch = watchingGit(join(folder, "watching"), {
      before: `case "$*" in *"${words}"*) touch '${lockOfBranch()}' ;; esac`,
    });
  }

  function lettingGo(): Retries {
    return {
      pausesMs: [0],
      pause: async () => {
        unwatch();
        rmSync(lockOfBranch());
      },
    };
  }

  it("is joined once the other git lets go", async () => {
    holdBranchAt(`update-ref ${BRANCH}`);
    expect(await askToJoin(nextBoros(lettingGo()))).toMatchObject({ kind: "joined", from: verified });
    expect(await readStream()).toMatchObject({ prices: "12\n25\n", status: "## boros/stream-1" });
  });

  it("fails the order when the other git never lets go, is not said to clash, and is left as it was", async () => {
    holdBranchAt(`update-ref ${BRANCH}`);
    await expect(askToJoin()).rejects.toThrow(
      /^The branch boros\/stream-1 could not be moved, and not for a conflict\. Git said: .*stream-1\.lock/s,
    );
    expect(await readStream()).toEqual(AS_VERIFIED());
  });

  it("is taken back once the other git lets go", async () => {
    await joinClash();
    holdBranchAt(`update-ref ${BRANCH}`);
    expect(await askAsToday(nextBoros(lettingGo()))).toStrictEqual(CLASH);
    expect(await readStream()).toEqual(AS_VERIFIED());
  });

  it("is answered where the branch is when the other git took it elsewhere, which no boros joined", async () => {
    const made = ["commit-tree", `${verified}^{tree}`, "-p", verified, "-m", "Made by another git"];
    const elsewhere = CommitIdSchema.parse(await gitOutput(project.repository, made));
    unwatch = watchingGit(join(folder, "watching"), {
      before: `case "$*" in *"update-ref ${JOINED}"*) "$REAL_GIT" update-ref ${BRANCH} ${elsewhere} ;; esac`,
    });

    expect(await askToJoin()).toStrictEqual({ kind: "rebased", head: elsewhere });
    expect(await readStream()).toEqual({ ...AS_VERIFIED(), head: elsewhere });
  });
});

describe("the commit that a joining was made from", () => {
  const isKept = (commit: CommitId) =>
    gitOutput(project.repository, ["merge-base", "--is-ancestor", commit, JOINED]).then(
      () => true,
      () => false,
    );
  const everythingLeft = () => streamsLeftIn(join(folder, "workspaces"), project.repository);

  it("is within reach of a name of the stream after it was joined, and after it was taken back", async () => {
    await joinClash();
    expect(await isKept(verified)).toBe(true);
    await askAsToday();
    expect(await isKept(verified)).toBe(true);
  });

  it("is kept while the joining after it is the last one, and no longer once there is another", async () => {
    const once = await joinClash();
    const joinAgain = async (head: CommitId, prices: string): Promise<CommitId> => {
      const entered = await sealPrices(other, prices);
      await nextBoros().integrate(project, other, entered);
      const outcome = await nextBoros().putOnTopOfTrunk(project, first, head, WISH);
      if (outcome.kind !== "joined") throw new Error(`Nothing was joined: ${outcome.kind}.`);
      return outcome.head;
    };

    const twice = await joinAgain(once, "14\n20\n");
    expect([await isKept(once), await isKept(verified)]).toEqual([true, true]);
    await joinAgain(twice, "16\n20\n");
    expect([await isKept(twice), await isKept(once), await isKept(verified)]).toEqual([true, true, false]);
    const subject = await gitOutput(project.repository, ["log", "-1", "--format=%s", JOINED]);
    expect(subject).toBe("The clashes joined in boros/stream-1");
  });

  it("leaves no name once the joined head is in the trunk", async () => {
    const head = await joinClash();
    expect((await everythingLeft()).names).toContain(JOINED);

    const entered = { kind: "merged", commit: head };
    expect(await nextBoros().integrate(project, first, head)).toStrictEqual(entered);
    expect(await everythingLeft()).toEqual(NOTHING_LEFT);
  });

  it("leaves no name once the stream is discarded", async () => {
    await joinClash();
    await nextBoros().discard(project, first);
    expect(await everythingLeft()).toEqual(NOTHING_LEFT);
  });
});

import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import type { CommitId } from "@boros/kernel";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GitWorkspaces } from "../git-workspaces.ts";
import { gitOutput } from "../shared/git.ts";
import { commitAt, createRemote, receivingWith, watchingGit } from "../testing/index.ts";
import {
  first,
  onCommit,
  openShopOfStreams,
  type ShopOfStreams,
  second,
  TRUNK,
  third,
} from "../testing/shop-of-streams.ts";

vi.setConfig({ testTimeout: 60_000 });

const root = mkdtempSync(join(tmpdir(), "boros-entry-of-batch-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const LEFT_BEHIND = { kind: "left_behind" };
const NO_PAUSE = { pausesMs: [0], pause: async () => {} };
const PLACES = ["at a remote", "in no remote"] as const;
const PUSH_OF_TRUNK = `*" push "*":${TRUNK}"*`;

let cases = 0;
let shop: ShopOfStreams;
let remote: string;
let keptAtRemote: ProjectConfig;
let boros: GitWorkspaces;
let start: string;
let unwatch = () => {};

const nextBoros = () => new GitWorkspaces(join(shop.folder, "workspaces"), NO_PAUSE, NO_PAUSE);

beforeEach(async () => {
  shop = await openShopOfStreams(join(root, `case-${++cases}`));
  remote = await createRemote(shop.folder, shop.project.repository);
  keptAtRemote = ProjectConfigSchema.parse({ ...shop.project, remote: { url: remote } });
  boros = nextBoros();
  start = await commitAt(remote, TRUNK);
});

afterEach(() => {
  unwatch();
  unwatch = () => {};
});

function watchGit(pieces: { before?: string; after?: string }): void {
  unwatch = watchingGit(join(shop.folder, "watching"), pieces);
}

function projectKept(place: (typeof PLACES)[number]): { project: ProjectConfig; holder: string } {
  return place === "at a remote"
    ? { project: keptAtRemote, holder: remote }
    : { project: shop.project, holder: shop.project.repository };
}

async function putThreeTogether() {
  const ofFirst = await shop.sealStep(first, { "model.txt": "a book\n" });
  const ownOfSecond = await shop.sealStep(second, { "endpoint.txt": "GET /books\n" });
  const ownOfThird = await shop.sealStep(third, { "prices.txt": "12\n" });
  await shop.putSecond(ownOfSecond, onCommit(ofFirst));
  const ofSecond = await shop.headOfSecond();
  await shop.workspaces.putOwnCommitsOnTopOf(shop.project, third, ownOfThird, onCommit(ofSecond));
  const ofThird = await shop.workspaces.streamHead(shop.project, third);
  return { ofFirst, ofSecond, ofThird };
}

const readBranchesOfStreams = () => shop.git(["for-each-ref", "refs/heads/boros"]);

async function readBothTrunks() {
  return { here: await commitAt(shop.project.repository, TRUNK), there: await commitAt(remote, TRUNK) };
}

function commitFromOutside(holder: string): Promise<string> {
  return gitOutput(holder, ["commit-tree", `${TRUNK}^{tree}`, "-p", TRUNK, "-m", "Change it elsewhere"]);
}

describe("three streams that stand one on the other, entering the trunk together", () => {
  it.each(PLACES)("move the trunk of a project kept %s once, and each is merged", async (place) => {
    const { project, holder } = projectKept(place);
    const { ofFirst, ofSecond, ofThird } = await putThreeTogether();
    const received = join(shop.folder, "received");
    await receivingWith(remote, `cat >> '${received}'`);

    const entered = { kind: "in_trunk", commit: ofThird };
    for (const _time of ["first", "second"])
      expect(await boros.moveTrunkToLastOfBatch(project, third, ofThird)).toStrictEqual(entered);
    expect(await commitAt(holder, TRUNK)).toBe(ofThird);
    const pushed = existsSync(received) ? readFileSync(received, "utf8") : "";
    expect(pushed).toBe(place === "at a remote" ? `${start} ${ofThird} ${TRUNK}\n` : "");

    for (const [stream, commit] of [
      [second, ofSecond],
      [third, ofThird],
      [first, ofFirst],
    ] as const)
      expect(await boros.integrate(project, stream, commit)).toStrictEqual({ kind: "merged", commit });
    expect(await readBranchesOfStreams()).toBe("");
    expect(await commitAt(shop.project.repository, TRUNK)).toBe(ofThird);
  });
});

describe("a trunk that something else moves before the streams that enter together", () => {
  it.each(PLACES)(
    "leaves them behind when it moved before it was read, in a project kept %s",
    async (place) => {
      const { project, holder } = projectKept(place);
      const { ofThird } = await putThreeTogether();
      const branches = await readBranchesOfStreams();
      const theirs = await commitFromOutside(holder);
      await gitOutput(holder, ["update-ref", TRUNK, theirs]);

      expect(await boros.moveTrunkToLastOfBatch(project, third, ofThird)).toStrictEqual(LEFT_BEHIND);
      expect(await commitAt(holder, TRUNK)).toBe(theirs);
      expect(await commitAt(shop.project.repository, TRUNK)).toBe(theirs);
      expect(await readBranchesOfStreams()).toBe(branches);
    },
  );

  it.each(PLACES)(
    "leaves them behind when it moved after it was read and before it took them, in a project kept %s",
    async (place) => {
      const { project, holder } = projectKept(place);
      const { ofThird } = await putThreeTogether();
      const branches = await readBranchesOfStreams();
      const theirs = await commitFromOutside(holder);
      const move = place === "at a remote" ? PUSH_OF_TRUNK : `*"update-ref ${TRUNK} ${ofThird}"*`;
      watchGit({
        before: `case "$*" in ${move}) "$REAL_GIT" -C '${holder}' update-ref ${TRUNK} ${theirs} ;; esac`,
      });

      expect(await boros.moveTrunkToLastOfBatch(project, third, ofThird)).toStrictEqual(LEFT_BEHIND);
      unwatch();
      expect(await commitAt(holder, TRUNK)).toBe(theirs);
      expect(await commitAt(shop.project.repository, TRUNK)).toBe(theirs);
      expect(await readBranchesOfStreams()).toBe(branches);
    },
  );

  it("is sent to no remote that does not hold it yet when it leaves them behind", async () => {
    const { ofThird } = await putThreeTogether();
    const ours = await commitFromOutside(shop.project.repository);
    await shop.git(["update-ref", TRUNK, ours]);

    expect(await boros.moveTrunkToLastOfBatch(keptAtRemote, third, ofThird)).toStrictEqual(LEFT_BEHIND);
    expect(await readBothTrunks()).toEqual({ here: ours, there: start });
  });

  it("is no reason to leave them behind when it could not be moved and is where it was", async () => {
    const { ofThird } = await putThreeTogether();
    await boros.trunkHead(shop.project);
    const lock = join(shop.project.repository, `${TRUNK}.lock`);
    writeFileSync(lock, "");

    await expect(boros.moveTrunkToLastOfBatch(shop.project, third, ofThird)).rejects.toThrow(
      new Error(`The trunk main is still at ${start} and did not take the commit ${ofThird}.`),
    );
    rmSync(lock);
    const entered = { kind: "in_trunk", commit: ofThird };
    expect(await boros.moveTrunkToLastOfBatch(shop.project, third, ofThird)).toStrictEqual(entered);
  });
});

describe("a remote that fails while streams enter together", () => {
  async function expectNothingMovedAndThenEntry(ofThird: CommitId): Promise<void> {
    const branches = await readBranchesOfStreams();
    await expect(boros.moveTrunkToLastOfBatch(keptAtRemote, third, ofThird)).rejects.toThrow(
      "The branch main of the remote could not be read.",
    );
    unwatch();
    if (!existsSync(remote)) renameSync(`${remote}.away`, remote);
    expect(await readBothTrunks()).toEqual({ here: start, there: start });
    expect(await readBranchesOfStreams()).toBe(branches);

    const entered = { kind: "in_trunk", commit: ofThird };
    expect(await boros.moveTrunkToLastOfBatch(keptAtRemote, third, ofThird)).toStrictEqual(entered);
    expect(await readBothTrunks()).toEqual({ here: ofThird, there: ofThird });
  }

  it("moves nothing when it is away as it is read, and takes them once it is back", async () => {
    const { ofThird } = await putThreeTogether();
    renameSync(remote, `${remote}.away`);
    await expectNothingMovedAndThenEntry(ofThird);
  });

  it("moves nothing when it goes away before the push, and takes them once it is back", async () => {
    const { ofThird } = await putThreeTogether();
    watchGit({ before: `case "$*" in ${PUSH_OF_TRUNK}) mv '${remote}' '${remote}.away' ;; esac` });
    await expectNothingMovedAndThenEntry(ofThird);
  });

  it("says that the batch is in the trunk when the remote took it and its answer was lost", async () => {
    const { ofThird } = await putThreeTogether();
    watchGit({ after: `case "$*" in ${PUSH_OF_TRUNK}) exit 128 ;; esac` });

    const entered = { kind: "in_trunk", commit: ofThird };
    expect(await boros.moveTrunkToLastOfBatch(keptAtRemote, third, ofThird)).toStrictEqual(entered);
    expect(await readBothTrunks()).toEqual({ here: ofThird, there: ofThird });
  });
});

describe("a boros that dies while streams enter together", () => {
  it.each([
    { when: "before the remote took them", dies: "before", at: PUSH_OF_TRUNK, moved: [] },
    { when: "after the remote took them", dies: "after", at: PUSH_OF_TRUNK, moved: ["there"] },
    {
      when: "after its own trunk moved",
      dies: "after",
      at: `*"update-ref ${TRUNK} "*`,
      moved: ["there", "here"],
    },
  ])("$when is followed by one that takes them with the same order", async ({ dies, at, moved }) => {
    const { ofFirst, ofThird } = await putThreeTogether();
    await boros.trunkHead(keptAtRemote);
    const dead = join(shop.folder, "dead");
    const dying = `case "$*" in ${at}) case "$*" in *${ofThird}*) touch '${dead}' ;; esac ;; esac`;
    const everyCallOfTheDead = `[ ! -e '${dead}' ] || exit 128`;
    watchGit({
      before: `${dies === "before" ? dying : ""}\n${everyCallOfTheDead}`,
      after: `${dies === "after" ? dying : ""}\n${everyCallOfTheDead}`,
    });
    await expect(boros.moveTrunkToLastOfBatch(keptAtRemote, third, ofThird)).rejects.toThrow();
    unwatch();
    expect(await readBothTrunks()).toEqual({
      here: moved.includes("here") ? ofThird : start,
      there: moved.includes("there") ? ofThird : start,
    });

    const next = nextBoros();
    const entered = { kind: "in_trunk", commit: ofThird };
    for (const _time of ["first", "second"]) {
      expect(await next.moveTrunkToLastOfBatch(keptAtRemote, third, ofThird)).toStrictEqual(entered);
      expect(await readBothTrunks()).toEqual({ here: ofThird, there: ofThird });
    }
    const merged = { kind: "merged", commit: ofFirst };
    expect(await next.integrate(keptAtRemote, first, ofFirst)).toStrictEqual(merged);
  });
});

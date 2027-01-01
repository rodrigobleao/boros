import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CommitId } from "@boros/kernel";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GitWorkspaces } from "../git-workspaces.ts";
import { gitOutput } from "../shared/git.ts";
import { commitAt, fileAt, subjectsOf, watchingGit } from "../testing/index.ts";
import {
  BRANCH_OF_SECOND,
  HEADS_OF_SECOND,
  ON_TRUNK,
  onCommit,
  openShopOfStreams,
  type ShopOfStreams,
  second,
  TRUNK,
  third,
} from "../testing/shop-of-streams.ts";

vi.setConfig({ testTimeout: 60_000 });

const root = mkdtempSync(join(tmpdir(), "boros-own-commits-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let cases = 0;
let shop: ShopOfStreams;
let unwatch = () => {};

beforeEach(async () => {
  shop = await openShopOfStreams(join(root, `case-${++cases}`));
});

afterEach(() => {
  unwatch();
  unwatch = () => {};
});

async function expectFolderToFollowBranch(): Promise<void> {
  const { path } = await shop.nextBoros().locate(shop.project, second);
  expect(await gitOutput(path, ["status", "--porcelain", "--branch"])).toBe(`## boros/${second}`);
}

const HEADS_KEPT = `*"update-ref ${HEADS_OF_SECOND} "*`;
const BRANCH_MOVED = `*"update-ref ${BRANCH_OF_SECOND} "*`;

async function dieRightAfter(call: string, order: () => Promise<unknown>): Promise<void> {
  const dead = join(shop.folder, "dead");
  unwatch = watchingGit(join(shop.folder, "watching"), {
    before: `[ ! -e '${dead}' ] || exit 128`,
    after: `case "$*" in ${call}) touch '${dead}' ;; esac`,
  });
  await expect(order()).rejects.toThrow();
  unwatch();
}

const MOMENTS_OF_DEATH = [
  ["its heads were kept", HEADS_KEPT],
  ["its branch moved", BRANCH_MOVED],
] as const;

describe("a stream that a boros puts on another and dies, with the order given again by the next", () => {
  it.each(MOMENTS_OF_DEATH)("ends as if boros had lived when it died right after %s", async (_when, call) => {
    const { verified, last, placed } = await shop.putSecondOnFirst();
    await shop.putSecond(placed, onCommit(last));
    const lived = await shop.headOfSecond();
    await shop.takeSecondBack();

    await dieRightAfter(call, () => shop.putSecond(verified, onCommit(last)));
    const answered = await shop.putSecond(verified, onCommit(last), shop.nextBoros());
    expect(answered).toStrictEqual({ kind: "rebased", head: lived, onto: last });
    await expectFolderToFollowBranch();
  });

  it.each(MOMENTS_OF_DEATH)("enters the trunk alone when it died right after %s", async (_when, call) => {
    const { placed } = await shop.putSecondOnFirst();
    const trunk = await commitAt(shop.project.repository, TRUNK);

    await dieRightAfter(call, () => shop.putSecond(placed, ON_TRUNK));
    const answered = await shop.putSecond(placed, ON_TRUNK, shop.nextBoros());
    const head = await shop.headOfSecond();
    expect(answered).toStrictEqual({ kind: "rebased", head, onto: trunk });
    expect(await subjectsOf(shop.project.repository, head)).toEqual(["Do the step 0", "Start the project"]);
    await expectFolderToFollowBranch();
  });
});

describe("a stream that is taken back after a boros died", () => {
  const dieMovingOnAndTakeBack = async (call: string): Promise<void> => {
    const { verified, last, placed } = await shop.putSecondOnFirst();

    await dieRightAfter(call, () => shop.putSecond(placed, onCommit(last)));
    expect(await shop.takeSecondBack(shop.nextBoros())).toBe(verified);
    expect(await shop.headOfSecond()).toBe(verified);
    await expectFolderToFollowBranch();
  };

  it("knows its own commits when boros died right after its branch moved on", () =>
    dieMovingOnAndTakeBack(BRANCH_MOVED));

  it("knows its own commits when boros died right before its branch moved on", () =>
    dieMovingOnAndTakeBack(HEADS_KEPT));

  it("puts the folder right when boros died after the branch was taken back", async () => {
    const { verified } = await shop.putSecondOnFirst();

    await dieRightAfter(BRANCH_MOVED, () => shop.takeSecondBack());
    expect(await shop.headOfSecond()).toBe(verified);
    expect(await shop.takeSecondBack(shop.nextBoros())).toBe(verified);
    await expectFolderToFollowBranch();
  });

  it("puts the folder right when boros died after the branch was put on the trunk", async () => {
    const { verified, placed } = await shop.putSecondOnFirst();

    await dieRightAfter(BRANCH_MOVED, () => shop.putSecond(placed, ON_TRUNK));
    expect(await shop.takeSecondBack(shop.nextBoros())).toBe(verified);
    await expectFolderToFollowBranch();
  });
});

describe("a stream that another git works on while boros moves its own commits", () => {
  const ORDERS = [
    ["put on the trunk", (placed: CommitId) => shop.putSecond(placed, ON_TRUNK)],
    ["taken back", () => shop.takeSecondBack()],
  ] as const;

  it.each(ORDERS)("is %s from a folder that a git left elsewhere", async (_order, give) => {
    const { verified, placed } = await shop.putSecondOnFirst();
    const { path } = await shop.workspaces.locate(shop.project, second);
    await gitOutput(path, ["checkout", "--quiet", "--detach", TRUNK]);
    writeFileSync(join(path, "README.md"), "Left half done.\n");

    await give(placed);
    expect(await shop.headOfSecond()).toBe(verified);
    await expectFolderToFollowBranch();
  });

  it.each(ORDERS)("fails to be %s when its folder does not follow its branch", async (_order, give) => {
    const { verified, placed } = await shop.putSecondOnFirst();
    const { path } = await shop.workspaces.locate(shop.project, second);
    unwatch = watchingGit(join(shop.folder, "watching"), {
      after: `case "$*" in *"clean -ffd"*) touch '${join(path, "loose.txt")}' ;; esac`,
    });
    await expect(give(placed)).rejects.toThrow(
      `The workspace is not on boros/${second} with nothing loose. Git said:`,
    );
    unwatch();

    await give(placed);
    expect(await shop.headOfSecond()).toBe(verified);
    await expectFolderToFollowBranch();
  });

  it("moves no branch when another git wrote where the stream was put in the meantime", async () => {
    const { last, placed } = await shop.putSecondOnFirst();
    const write = `"$REAL_GIT" update-ref ${HEADS_OF_SECOND} ${last}`;
    unwatch = watchingGit(join(shop.folder, "watching"), {
      before: `case "$*" in ${HEADS_KEPT}) ${write} ;; esac`,
    });

    await expect(shop.putSecond(placed, onCommit(last))).rejects.toThrow(`update-ref ${HEADS_OF_SECOND}`);
    expect(await shop.headOfSecond()).toBe(placed);
  });

  it("takes along what another git put on the branch meanwhile, and says no commit under it", async () => {
    const verified = await shop.sealStep(second, { "endpoint.txt": "GET /books\n" });
    const later = await shop.sealStep(second, { "notes.txt": "two\n" }, 1);
    const last = await shop.sealStep(third, { "prices.txt": "12\n" });
    await shop.git(["update-ref", BRANCH_OF_SECOND, verified]);
    const once = join(shop.folder, "moved-once");
    const move = `[ -e '${once}' ] || { touch '${once}'; "$REAL_GIT" update-ref ${BRANCH_OF_SECOND} ${later} ${verified}; }`;
    unwatch = watchingGit(join(shop.folder, "watching"), {
      before: `case "$*" in ${BRANCH_MOVED}) ${move} ;; esac`,
    });

    const outcome = await shop.putSecond(verified, onCommit(last));
    const head = await shop.headOfSecond();
    expect(outcome).toStrictEqual({ kind: "rebased", head });
    expect(await commitAt(shop.project.repository, `${head}~2`)).toBe(last);
    expect(await fileAt(shop.project.repository, head, "notes.txt")).toBe("two");
  });

  it("fails with what git said when the branch will not move, after every pause", async () => {
    const { last, placed } = await shop.putSecondOnFirst();
    unwatch = watchingGit(join(shop.folder, "watching"), {
      before: `case "$*" in ${BRANCH_MOVED}) echo 'the branch is held' ; exit 128 ;; esac`,
    });
    const pauses: number[] = [];
    const pause = async (ms: number) => pauses.push(ms);
    const patient = new GitWorkspaces(join(shop.folder, "workspaces"), { pausesMs: [1, 2], pause });

    await expect(shop.putSecond(placed, onCommit(last), patient)).rejects.toThrow(
      new Error(
        `The branch boros/${second} could not be moved, and not for a conflict. Git said: the branch is held`,
      ),
    );
    expect(pauses).toEqual([1, 2]);
    expect(await shop.headOfSecond()).toBe(placed);
  });
});

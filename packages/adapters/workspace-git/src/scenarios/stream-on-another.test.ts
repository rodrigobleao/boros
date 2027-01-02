import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GitWorkspaces } from "../git-workspaces.ts";
import { gitOutput } from "../shared/git.ts";
import { commitAt, createRemote, receivingWith, watchingGit } from "../testing/index.ts";
import {
  letIn,
  letInOnceFilesPassed,
  ORDERS_INTO_TRUNK,
  putOnTop,
  ROUND_OWED,
  sayRefused,
} from "../testing/orders-into-trunk.ts";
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

const root = mkdtempSync(join(tmpdir(), "boros-stream-on-another-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const NO_PAUSE = { pausesMs: [0], pause: async () => {} };
const TAKEN_AWAY = "0".repeat(40);
const PLACES = ["at a remote", "in no remote"] as const;
const PUSH_OF_TRUNK = `*" push "*":${TRUNK}"*`;

let cases = 0;
let shop: ShopOfStreams;
let remote: string;
let received: string;
let keptAtRemote: ProjectConfig;
let boros: GitWorkspaces;
let start: string;
let unwatch = () => {};

const nextBoros = () => new GitWorkspaces(join(shop.folder, "workspaces"), NO_PAUSE, NO_PAUSE);

beforeEach(async () => {
  shop = await openShopOfStreams(join(root, `case-${++cases}`));
  remote = await createRemote(shop.folder, shop.project.repository);
  received = join(shop.folder, "received");
  await receivingWith(remote, `grep -v ' ${TAKEN_AWAY} ' >> '${received}'; true`);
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

const projectKept = (place: (typeof PLACES)[number]) =>
  place === "at a remote" ? keptAtRemote : shop.project;

const readReceived = () => (existsSync(received) ? readFileSync(received, "utf8") : "");

async function readEveryName() {
  return { here: await shop.git(["for-each-ref"]), there: await gitOutput(remote, ["for-each-ref"]) };
}

async function commitElsewhereOn(under: string): Promise<string> {
  return shop.git(["commit-tree", `${under}^{tree}`, "-p", under, "-m", "Change it elsewhere"]);
}

describe.each(ORDERS_INTO_TRUNK)("the order $order, for a stream that stands on another", ({ give }) => {
  it.each(PLACES)("leaves every name at its object in a project kept %s", async (place) => {
    const project = projectKept(place);
    const { ofFirst, ofSecond, ofThird } = await shop.putThreeTogether();
    await boros.trunkHead(project);
    const { path } = await boros.locate(project, second);
    writeFileSync(join(path, "loose.txt"), "half done\n");
    const before = await readEveryName();

    for (const _time of ["first", "second"]) {
      await expect(give(boros, project, second, ofSecond)).rejects.toThrow(sayRefused(second, ofFirst));
      await expect(give(boros, project, third, ofThird)).rejects.toThrow(sayRefused(third, ofSecond));
      expect(await readEveryName()).toEqual(before);
    }
    expect(readFileSync(join(path, "loose.txt"), "utf8")).toBe("half done\n");
    expect(readReceived()).toBe("");
  });

  it("sends nothing of a trunk that is ahead of the remote", async () => {
    const { ofFirst, ofSecond, ofThird } = await shop.putThreeTogether();
    await boros.trunkHead(keptAtRemote);
    const ahead = await commitElsewhereOn(start);
    await shop.git(["update-ref", TRUNK, ahead]);
    const before = await readEveryName();

    await expect(give(boros, keptAtRemote, second, ofSecond)).rejects.toThrow(sayRefused(second, ofFirst));
    await shop.git(["update-ref", TRUNK, ofFirst]);
    await expect(give(boros, keptAtRemote, third, ofThird)).rejects.toThrow(sayRefused(third, ofSecond));
    await shop.git(["update-ref", TRUNK, ahead]);
    expect(await readEveryName()).toEqual(before);
    expect(readReceived()).toBe("");
  });

  it("names the nearest commit for a head added while the stream was on its way to a lower one", async () => {
    const { ofFirst, ofSecond, ofThird } = await shop.putThreeTogether();
    const branch = `refs/heads/boros/${third}`;
    watchGit({ before: `case "$*" in *"update-ref ${branch} "*) exit 128 ;; esac` });
    const moving = boros.putOwnCommitsOnTopOf(shop.project, third, ofThird, onCommit(ofFirst));
    await expect(moving).rejects.toThrow("could not be moved");
    unwatch();
    await shop.git(["update-ref", branch, await commitElsewhereOn(ofThird)]);

    await expect(give(boros, shop.project, third, ofThird)).rejects.toThrow(sayRefused(third, ofSecond));
  });
});

describe("a trunk that is ahead of the remote and holds the commit under a stream", () => {
  async function putTrunkAheadWithFirst() {
    const streams = await shop.putThreeTogether();
    await boros.trunkHead(keptAtRemote);
    await shop.git(["update-ref", TRUNK, streams.ofFirst]);
    return streams;
  }

  it("is sent, and the stream enters after it", async () => {
    const { ofFirst, ofSecond } = await putTrunkAheadWithFirst();

    const merged = { kind: "merged", commit: ofSecond };
    expect(await letIn(boros, keptAtRemote, second, ofSecond)).toStrictEqual(merged);
    expect(readReceived()).toBe(`${start} ${ofFirst} ${TRUNK}\n${ofFirst} ${ofSecond} ${TRUNK}\n`);
  });

  it("is sent with the stream when a round may be owed, and not before its files passed", async () => {
    const { ofSecond } = await putTrunkAheadWithFirst();
    expect(await putOnTop(boros, keptAtRemote, second, ofSecond)).toStrictEqual({ kind: "on_top" });
    expect(await letInOnceFilesPassed(boros, keptAtRemote, second, ofSecond)).toStrictEqual(ROUND_OWED);
    expect(readReceived()).toBe("");

    await boros.keepFilesPassedByRemoteChecks(keptAtRemote, second, ofSecond);
    const merged = { kind: "merged", commit: ofSecond };
    expect(await letInOnceFilesPassed(boros, keptAtRemote, second, ofSecond)).toStrictEqual(merged);
    expect(readReceived()).toBe(`${start} ${ofSecond} ${TRUNK}\n`);
  });
});

describe("a trunk that loses the commit under a stream between its reading and its move", () => {
  const moveTrunkAt = (call: string, holder: string, to: string) =>
    watchGit({
      before: `case "$*" in ${call}) "$REAL_GIT" -C '${holder}' update-ref ${TRUNK} ${to} ;; esac`,
    });

  it.each(["back", "elsewhere"])("lets no stream in when it was moved %s in no remote", async (where) => {
    const { ofFirst, ofSecond } = await shop.putThreeTogether();
    await shop.git(["update-ref", TRUNK, ofFirst]);
    const to = where === "back" ? start : await commitElsewhereOn(start);
    moveTrunkAt(`*"update-ref ${TRUNK} ${ofSecond} "*`, shop.project.repository, to);

    const order = letIn(boros, shop.project, second, ofSecond);
    await expect(order).rejects.toThrow(sayRefused(second, ofFirst));
    expect(await commitAt(shop.project.repository, TRUNK)).toBe(to);
    expect(await shop.headOfSecond()).toBe(ofSecond);
  });

  it("lets no stream in when the remote was moved back, and does not send that commit again", async () => {
    const { ofFirst, ofSecond } = await shop.putThreeTogether();
    await boros.trunkHead(keptAtRemote);
    await shop.git(["update-ref", TRUNK, ofFirst]);
    await boros.trunkHead(keptAtRemote);
    const pushed = join(shop.folder, "pushed");
    watchGit({
      before: `case "$*" in ${PUSH_OF_TRUNK}) echo push >> '${pushed}'; "$REAL_GIT" -C '${remote}' update-ref ${TRUNK} ${start} ;; esac`,
    });

    const order = letIn(boros, keptAtRemote, second, ofSecond);
    await expect(order).rejects.toThrow(sayRefused(second, ofFirst));
    expect(await commitAt(remote, TRUNK)).toBe(start);
    expect(await commitAt(shop.project.repository, TRUNK)).toBe(start);
    expect(await shop.headOfSecond()).toBe(ofSecond);
    expect(readReceived()).toBe(`${start} ${ofFirst} ${TRUNK}\n`);
    expect(readFileSync(pushed, "utf8")).toBe("push\n");
  });

  it("lets no stream in with a trunk that was never sent when the remote was moved back", async () => {
    const before = await commitElsewhereOn(start);
    await shop.git(["update-ref", TRUNK, before]);
    await boros.trunkHead(keptAtRemote);
    const { ofFirst, ofSecond } = await shop.putThreeTogether();
    await shop.git(["update-ref", TRUNK, ofFirst]);
    await boros.keepFilesPassedByRemoteChecks(keptAtRemote, second, ofSecond);
    moveTrunkAt(`*" push "*"${ofSecond}:${TRUNK}"*`, remote, start);

    const order = letInOnceFilesPassed(boros, keptAtRemote, second, ofSecond);
    await expect(order).rejects.toThrow(sayRefused(second, ofFirst));
    expect(readReceived()).toBe(`${start} ${before} ${TRUNK}\n`);
    expect(await commitAt(shop.project.repository, TRUNK)).toBe(start);
  });

  it.each(ORDERS_INTO_TRUNK)(
    "rebases no stream that it had left behind, by the order $order",
    async ({ give }) => {
      const { ofFirst, ofSecond } = await shop.putThreeTogether();
      await shop.git(["update-ref", TRUNK, await commitElsewhereOn(ofFirst)]);
      moveTrunkAt(`*"clean -ffd"*`, shop.project.repository, start);

      const order = give(boros, shop.project, second, ofSecond);
      await expect(order).rejects.toThrow(sayRefused(second, ofFirst));
      expect(await shop.headOfSecond()).toBe(ofSecond);
    },
  );
});

describe("a trunk that loses the commit under a stream whose clash is about to be joined", () => {
  const catalogue = (map: string, globe: string) =>
    `the first book\n${map}\n${globe}\nan atlas\nthe last book\n`;

  it("has nothing joined with what it holds then", async () => {
    const ofFirst = await shop.sealStep(first, { "model.txt": "a book\n" });
    const own = await shop.sealStep(second, { "catalogue.txt": catalogue("two maps", "a globe") });
    const beside = await shop.sealStep(third, { "catalogue.txt": catalogue("a map", "two globes") });
    await shop.putSecond(own, onCommit(ofFirst));
    await boros.putOwnCommitsOnTopOf(shop.project, third, beside, onCommit(ofFirst));
    await shop.git(["update-ref", TRUNK, await boros.streamHead(shop.project, third)]);
    const ofSecond = await shop.headOfSecond();
    watchGit({
      before: `case "$*" in *" merge-tree "*) "$REAL_GIT" -C '${shop.project.repository}' update-ref ${TRUNK} ${beside} ;; esac`,
    });

    const wish = { answer: { kind: "joined" }, maxCharsOfPlaces: 1_000 } as const;
    const order = boros.putOnTopOfTrunk(shop.project, second, ofSecond, wish);
    await expect(order).rejects.toThrow(sayRefused(second, ofFirst));
    expect(await shop.headOfSecond()).toBe(ofSecond);
  });
});

describe("a stream that was never put on another", () => {
  it("has the remote read once by each order, and nothing sent but itself", async () => {
    const verified = await shop.sealStep(second, { "endpoint.txt": "GET /books\n" });
    await boros.trunkHead(keptAtRemote);
    const asked = join(shop.folder, "asked");
    const keepCall = (call: string) => `*" ${call} "*) echo ${call} >> '${asked}' ;;`;
    watchGit({ before: `case "$*" in ${keepCall("fetch")} ${keepCall("push")} esac` });

    expect(await putOnTop(boros, keptAtRemote, second, verified)).toStrictEqual({ kind: "on_top" });
    expect(readFileSync(asked, "utf8")).toBe("fetch\n");
    const merged = { kind: "merged", commit: verified };
    expect(await letIn(boros, keptAtRemote, second, verified)).toStrictEqual(merged);
    expect(readFileSync(asked, "utf8")).toBe("fetch\nfetch\npush\npush\n");
    expect(readReceived()).toBe(`${start} ${verified} ${TRUNK}\n`);
  });

  it("enters as ever a remote that was moved back right before", async () => {
    const before = await commitElsewhereOn(start);
    await shop.git(["update-ref", TRUNK, before]);
    await boros.trunkHead(keptAtRemote);
    const verified = await shop.sealStep(second, { "endpoint.txt": "GET /books\n" });
    watchGit({
      before: `case "$*" in ${PUSH_OF_TRUNK}) "$REAL_GIT" -C '${remote}' update-ref ${TRUNK} ${start} ;; esac`,
    });

    const merged = { kind: "merged", commit: verified };
    expect(await letIn(boros, keptAtRemote, second, verified)).toStrictEqual(merged);
    expect(await commitAt(remote, TRUNK)).toBe(verified);
  });
});

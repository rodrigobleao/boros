import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Troubles } from "@boros/application";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { gitOutput } from "./git.ts";
import { followRemote, REMOTE_LIMITS, type Remote } from "./remote.ts";
import { commitAt, createRemote, createRepository, pushedElsewhere, watchingGit } from "./testing/index.ts";

const root = mkdtempSync(join(tmpdir(), "boros-remote-moved-back-reads-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const AT_ONCE = { pausesMs: [0], pause: async () => {} };
const SUBJECT = "the remote of the project shop";
const MARK = "refs/boros/remote/main";

function saidOfMovedBack(was: string, now: string): string {
  return `The branch main of the remote was moved back, behind where boros knew it to be: the trunk main of boros was at ${was} and follows it to ${now} now, and sends nothing there.`;
}

let cases = 0;
let folder: string;
let repository: string;
let remote: Remote;
let told: [string, readonly string[]][];
let start: string;

beforeEach(async () => {
  folder = join(root, `case-${++cases}`);
  repository = await createRepository(folder, { "README.md": "A shop.\n" });
  remote = { url: await createRemote(folder, repository), branch: "main", credentials: undefined };
  told = [];
  start = await commitAt(repository, "main");
});

const troubles: Troubles = { tell: ({ about }, wrong) => told.push([about, wrong]) };

function readTelling(): Promise<void> {
  return followRemote(repository, "main", remote, AT_ONCE, REMOTE_LIMITS, { troubles, project: "shop" });
}

function ownerMovesRemoteBackTo(commit: string): Promise<string> {
  return gitOutput(remote.url, ["update-ref", "refs/heads/main", commit]);
}

describe("a trunk that boros sent to the remote", () => {
  it("is not sent again once the owner moved the remote back, with no read in between", async () => {
    const tree = await gitOutput(repository, ["rev-parse", "main^{tree}"]);
    const ours = await gitOutput(repository, ["commit-tree", tree, "-p", "main", "-m", "Verified here"]);
    await gitOutput(repository, ["update-ref", "refs/heads/main", ours]);
    await followRemote(repository, "main", remote, AT_ONCE);
    expect(await commitAt(remote.url, "main")).toBe(ours);
    await ownerMovesRemoteBackTo(start);

    await followRemote(repository, "main", remote, AT_ONCE);
    expect(await commitAt(repository, "main")).toBe(start);
    expect(await commitAt(remote.url, "main")).toBe(start);
  });
});

describe("a boros that died while it followed a remote back", () => {
  it("follows it back at the next read, says so, and moves the mark, when the trunk was already back", async () => {
    const theirs = await pushedElsewhere(folder, remote.url, "notes.txt", "from the owner");
    await readTelling();
    await ownerMovesRemoteBackTo(start);
    await gitOutput(repository, ["update-ref", "refs/heads/main", start]);

    await readTelling();
    expect(await commitAt(repository, "main")).toBe(start);
    expect(await commitAt(repository, MARK)).toBe(start);
    expect(await commitAt(remote.url, "main")).toBe(start);
    expect(told).toEqual([
      [SUBJECT, [saidOfMovedBack(theirs, start)]],
      [SUBJECT, []],
    ]);
  });

  it("keeps the mark until the trunk is back, so the next read follows it back and sends nothing", async () => {
    const theirs = await pushedElsewhere(folder, remote.url, "notes.txt", "from the owner");
    await readTelling();
    await ownerMovesRemoteBackTo(start);
    const stop = watchingGit(join(folder, "bin"), {
      before: `case "$*" in *"update-ref refs/heads/main ${start}"*) exit 1;; esac`,
    });
    try {
      await expect(readTelling()).rejects.toThrow(/update-ref/);
    } finally {
      stop();
    }
    expect(await commitAt(repository, MARK)).toBe(theirs);
    expect(told).toEqual([]);

    await readTelling();
    expect(await commitAt(repository, "main")).toBe(start);
    expect(await commitAt(remote.url, "main")).toBe(start);
  });

  it("has said it before the mark moves", async () => {
    const theirs = await pushedElsewhere(folder, remote.url, "notes.txt", "from the owner");
    await readTelling();
    await ownerMovesRemoteBackTo(start);
    const stop = watchingGit(join(folder, "bin"), {
      before: `case "$*" in *"update-ref ${MARK} ${start}"*) exit 1;; esac`,
    });
    try {
      await expect(readTelling()).rejects.toThrow(/update-ref/);
    } finally {
      stop();
    }
    expect(await commitAt(repository, MARK)).toBe(theirs);
    expect(await commitAt(repository, "main")).toBe(start);
    expect(told).toEqual([
      [SUBJECT, [saidOfMovedBack(theirs, start)]],
      [SUBJECT, []],
    ]);
  });

  it("names where the trunk was, when it was not where boros knew the remote to be", async () => {
    const between = await pushedElsewhere(folder, remote.url, "notes.txt", "from the owner");
    await pushedElsewhere(folder, remote.url, "notes.txt", "from the owner again");
    await readTelling();
    await gitOutput(repository, ["update-ref", "refs/heads/main", between]);
    await ownerMovesRemoteBackTo(start);

    await readTelling();
    expect(await commitAt(repository, "main")).toBe(start);
    expect(told).toEqual([
      [SUBJECT, [saidOfMovedBack(between, start)]],
      [SUBJECT, []],
    ]);
  });
});

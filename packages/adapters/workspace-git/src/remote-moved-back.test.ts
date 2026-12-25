import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema, type Troubles } from "@boros/application";
import { type CommitId, type StreamId, StreamIdSchema } from "@boros/kernel";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { ENDING_WAITS } from "./at-work.ts";
import { isAncestor } from "./checkout.ts";
import { gitOutput } from "./git.ts";
import { GitWorkspaces } from "./git-workspaces.ts";
import { REBASE_RETRIES } from "./rebase.ts";
import {
  commitAt,
  createRemote,
  createRepository,
  parentsIn,
  pushedElsewhere,
  watchingGit,
} from "./testing/index.ts";

const root = mkdtempSync(join(tmpdir(), "boros-remote-moved-back-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const first = StreamIdSchema.parse("stream-1");
const second = StreamIdSchema.parse("stream-2");
const third = StreamIdSchema.parse("stream-3");
const label = { ask: 1, step: 0, attempt: 1, title: "Add the book model" };
const AT_ONCE = { pausesMs: [0], pause: async () => {} };
const SUBJECT = "the remote of the project shop";

function saidOfMovedBack(was: string, now: string): string {
  return `The branch main of the remote was moved back, behind where boros knew it to be: the trunk main of boros was at ${was} and follows it to ${now} now, and sends nothing there.`;
}

let cases = 0;
let folder: string;
let remote: string;
let project: ProjectConfig;
let told: [string, readonly string[]][];
let workspaces: GitWorkspaces;
let start: string;

beforeEach(async () => {
  folder = join(root, `case-${++cases}`);
  const repository = await createRepository(folder, { "README.md": "A shop.\n" });
  remote = await createRemote(folder, repository);
  project = ProjectConfigSchema.parse({
    id: "shop",
    organization: "acme",
    repository,
    remote: { url: remote },
  });
  told = [];
  const troubles: Troubles = { tell: (about, wrong) => told.push([about, wrong]) };
  workspaces = new GitWorkspaces(join(folder, "workspaces"), REBASE_RETRIES, AT_ONCE, ENDING_WAITS, troubles);
  start = await commitAt(repository, "main");
});

async function sealedIn(stream: StreamId, file: string): Promise<CommitId> {
  const { path } = await workspaces.prepare(project, stream);
  writeFileSync(join(path, file), `${file} of ${stream}\n`);
  return workspaces.seal(project, stream, label);
}

function ownerMovesRemoteBackTo(commit: string): Promise<string> {
  return gitOutput(remote, ["update-ref", "refs/heads/main", commit]);
}

describe("a remote whose branch the owner moved back", () => {
  it("is followed back when a stream that entered is forced out, with no read in between, and said once", async () => {
    const entered = await sealedIn(first, "model.txt");
    expect(await workspaces.integrate(project, first, entered)).toEqual({ kind: "merged", commit: entered });
    await ownerMovesRemoteBackTo(start);

    const { path } = await workspaces.prepare(project, second);
    expect(await commitAt(project.repository, "main")).toBe(start);
    expect(await commitAt(remote, "main")).toBe(start);
    expect(existsSync(join(path, "model.txt"))).toBe(false);
    expect(told).toEqual([
      [SUBJECT, [saidOfMovedBack(entered, start)]],
      [SUBJECT, []],
    ]);
  });

  it("is followed back after a plain read of a commit from elsewhere, and the candidate goes on that trunk", async () => {
    const candidate = await sealedIn(first, "model.txt");
    const theirs = await pushedElsewhere(folder, remote, "notes.txt", "from the owner");
    expect(await workspaces.onTrunk(project, first, candidate)).not.toBe(candidate);
    expect(await commitAt(project.repository, "main")).toBe(theirs);
    await ownerMovesRemoteBackTo(start);

    const answer = await workspaces.onTrunk(project, first, candidate);
    expect(await parentsIn(project.repository, `${answer}^!`)).toEqual([[answer, start]]);
    expect(await commitAt(project.repository, `${answer}^{tree}`)).toBe(
      await commitAt(project.repository, `${candidate}^{tree}`),
    );
    expect(await commitAt(project.repository, "main")).toBe(start);
    expect(await commitAt(remote, "main")).toBe(start);
    expect(told).toEqual([
      [SUBJECT, [saidOfMovedBack(theirs, start)]],
      [SUBJECT, []],
    ]);
  });

  it("says nothing more and moves nothing at the next read, and says it again when it is moved back again", async () => {
    const entered = await sealedIn(first, "model.txt");
    await workspaces.integrate(project, first, entered);
    await ownerMovesRemoteBackTo(start);
    await workspaces.prepare(project, second);

    await workspaces.prepare(project, third);
    expect(told).toHaveLength(2);
    expect(await commitAt(project.repository, "main")).toBe(start);
    expect(await commitAt(remote, "main")).toBe(start);

    const candidate = await sealedIn(third, "stock.txt");
    const theirs = await pushedElsewhere(folder, remote, "notes.txt", "from the owner");
    await workspaces.onTrunk(project, third, candidate);
    await ownerMovesRemoteBackTo(start);
    await workspaces.onTrunk(project, third, candidate);
    expect(told.slice(2)).toEqual([
      [SUBJECT, [saidOfMovedBack(theirs, start)]],
      [SUBJECT, []],
    ]);
  });

  it("is followed back by a stream that enters, which then enters on that trunk", async () => {
    const entered = await sealedIn(first, "model.txt");
    const waiting = await sealedIn(second, "stock.txt");
    await workspaces.integrate(project, first, entered);
    await ownerMovesRemoteBackTo(start);

    expect(await workspaces.integrate(project, second, waiting)).toEqual({ kind: "merged", commit: waiting });
    expect(await commitAt(remote, "main")).toBe(waiting);
    expect(await isAncestor(remote, entered, waiting)).toBe(false);
    expect(told).toEqual([
      [SUBJECT, [saidOfMovedBack(entered, start)]],
      [SUBJECT, []],
    ]);
  });

  it("is followed back and said when the remote refuses a stream because it was moved back in the meantime", async () => {
    const entered = await sealedIn(first, "model.txt");
    await workspaces.integrate(project, first, entered);
    const next = await sealedIn(second, "stock.txt");
    const once = join(folder, "moved-once");
    const moving = `"$REAL_GIT" --git-dir='${remote}' update-ref refs/heads/main ${start}`;
    const stop = watchingGit(join(folder, "bin"), {
      before: `case "$*" in *" push "*) if [ ! -e '${once}' ]; then : > '${once}'; ${moving}; exit 1; fi;; esac`,
    });
    try {
      expect((await workspaces.integrate(project, second, next)).kind).toBe("rebased");
    } finally {
      stop();
    }
    expect(await commitAt(project.repository, "main")).toBe(start);
    expect(await commitAt(remote, "main")).toBe(start);
    expect(told).toEqual([
      [SUBJECT, [saidOfMovedBack(entered, start)]],
      [SUBJECT, []],
    ]);
  });

  it("is followed back without a place to say it", async () => {
    const silent = new GitWorkspaces(join(folder, "workspaces"), REBASE_RETRIES, AT_ONCE);
    const { path } = await silent.prepare(project, first);
    writeFileSync(join(path, "model.txt"), "a book\n");
    const entered = await silent.seal(project, first, label);
    await silent.integrate(project, first, entered);
    await ownerMovesRemoteBackTo(start);

    await silent.prepare(project, second);
    expect(await commitAt(project.repository, "main")).toBe(start);
    expect(await commitAt(remote, "main")).toBe(start);
    expect(told).toEqual([]);
  });
});

describe("a stream that enters a remote", () => {
  it("moves the mark of the remote before the trunk, so a boros that dies between follows a later moving back", async () => {
    const entered = await sealedIn(first, "model.txt");
    const stop = watchingGit(join(folder, "bin"), {
      before: `case "$*" in *"update-ref refs/heads/main ${entered}"*) exit 1;; esac`,
    });
    try {
      await expect(workspaces.integrate(project, first, entered)).rejects.toThrow(/update-ref/);
    } finally {
      stop();
    }
    expect(await commitAt(project.repository, "refs/boros/remote/main")).toBe(entered);
    expect(await commitAt(project.repository, "main")).toBe(start);
    await ownerMovesRemoteBackTo(start);

    await workspaces.prepare(project, second);
    expect(await commitAt(project.repository, "main")).toBe(start);
    expect(await commitAt(remote, "main")).toBe(start);
    expect(told).toEqual([
      [SUBJECT, [saidOfMovedBack(entered, start)]],
      [SUBJECT, []],
    ]);
  });
});

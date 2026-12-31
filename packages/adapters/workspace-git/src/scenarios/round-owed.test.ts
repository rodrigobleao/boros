import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { type CommitId, StreamIdSchema } from "@boros/kernel";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { GitWorkspaces } from "../git-workspaces.ts";
import { commitAt, createRemote, createRepository, pushedElsewhere, watchingGit } from "../testing/index.ts";

const root = mkdtempSync(join(tmpdir(), "boros-round-owed-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const ROUND_OWED = { kind: "round_owed" } as const;
const TRUNK = "refs/heads/main";
const first = StreamIdSchema.parse("stream-1");
const second = StreamIdSchema.parse("stream-2");

let cases = 0;
let folder: string;
let remote: string;
let alone: ProjectConfig;
let project: ProjectConfig;
let workspaces: GitWorkspaces;
let start: string;
let unwatch = () => {};

beforeEach(async () => {
  folder = join(root, `case-${++cases}`);
  const repository = await createRepository(folder, { "README.md": "A shop.\n" });
  remote = await createRemote(folder, repository);
  alone = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
  project = ProjectConfigSchema.parse({ ...alone, remote: { url: remote } });
  workspaces = new GitWorkspaces(join(folder, "workspaces"));
  start = await commitAt(repository, TRUNK);
});

afterEach(() => {
  unwatch();
  unwatch = () => {};
});

async function sealFile(stream: typeof first, file: string): Promise<CommitId> {
  const { path } = await workspaces.prepare(alone, stream);
  writeFileSync(join(path, file), `${file}\n`);
  return workspaces.seal(alone, stream, { ask: 1, step: 0, attempt: 1, title: `Write ${file}` });
}

async function readBothTrunks() {
  return { here: await commitAt(project.repository, TRUNK), there: await commitAt(remote, TRUNK) };
}

describe("a stream that enters only when its files passed, and a remote that moved after they did", () => {
  it("goes on top of what the remote holds, and enters once its files passed there", async () => {
    const verified = await sealFile(first, "model.txt");
    await workspaces.keepFilesPassedByRemoteChecks(project, first, verified);
    const theirs = await pushedElsewhere(folder, remote, "notes.txt", "from the owner");

    const outcome = await workspaces.integrate(project, first, verified, ROUND_OWED);
    const head = await workspaces.streamHead(project, first);
    expect(outcome).toStrictEqual({ kind: "rebased", head, onto: theirs });
    expect(await workspaces.integrate(project, first, head, ROUND_OWED)).toStrictEqual(ROUND_OWED);
    expect(await readBothTrunks()).toEqual({ here: theirs, there: theirs });

    await workspaces.keepFilesPassedByRemoteChecks(project, first, head);
    const entered = await workspaces.integrate(project, first, head, ROUND_OWED);
    expect(entered).toStrictEqual({ kind: "merged", commit: head });
    expect(await readBothTrunks()).toEqual({ here: head, there: head });
  });
});

describe("a stream that enters only when its files passed, in a project with no remote", () => {
  it("is held out of the trunk until they are kept as passed", async () => {
    const verified = await sealFile(first, "model.txt");
    expect(await workspaces.integrate(alone, first, verified, ROUND_OWED)).toStrictEqual(ROUND_OWED);
    expect(await commitAt(alone.repository, TRUNK)).toBe(start);
    expect(await commitAt(alone.repository, `refs/heads/boros/${first}`)).toBe(verified);

    await workspaces.keepFilesPassedByRemoteChecks(alone, first, verified);
    const entered = await workspaces.integrate(alone, first, verified, ROUND_OWED);
    expect(entered).toStrictEqual({ kind: "merged", commit: verified });
    expect(await commitAt(alone.repository, TRUNK)).toBe(verified);
  });
});

describe("a stream that finds a trunk of boros that the remote does not hold yet", () => {
  async function enterTrunkOfBorosAlone(): Promise<CommitId> {
    const commit = await sealFile(first, "model.txt");
    expect(await workspaces.integrate(alone, first, commit)).toEqual({ kind: "merged", commit });
    return commit;
  }

  it("sends the remote nothing while a round is owed, and both once its files passed", async () => {
    const trunk = await enterTrunkOfBorosAlone();
    const verified = await sealFile(second, "endpoint.txt");

    expect(await workspaces.integrate(project, second, verified, ROUND_OWED)).toStrictEqual(ROUND_OWED);
    expect(await readBothTrunks()).toEqual({ here: trunk, there: start });

    await workspaces.keepFilesPassedByRemoteChecks(project, second, verified);
    const entered = await workspaces.integrate(project, second, verified, ROUND_OWED);
    expect(entered).toStrictEqual({ kind: "merged", commit: verified });
    expect(await readBothTrunks()).toEqual({ here: verified, there: verified });
  });

  it("sends that trunk to the remote as ever when its files need not have passed", async () => {
    const verified = await sealFile(second, "endpoint.txt");
    const trunk = await enterTrunkOfBorosAlone();

    expect(await workspaces.integrate(project, second, verified)).toMatchObject({ kind: "rebased" });
    expect(await readBothTrunks()).toEqual({ here: trunk, there: trunk });
  });
});

describe("a boros that dies while it lets in a stream whose files passed", () => {
  const PUSH_OF_TRUNK = `*" push "*":${TRUNK}"*`;
  const MOVE_OF_TRUNK = `*"update-ref ${TRUNK} $VERIFIED"*`;

  it.each([
    { when: "before the remote took it", dies: "before", at: PUSH_OF_TRUNK, moved: [] },
    { when: "after the remote took it", dies: "after", at: PUSH_OF_TRUNK, moved: ["there"] },
    { when: "after its own trunk moved", dies: "after", at: MOVE_OF_TRUNK, moved: ["there", "here"] },
  ])("$when is followed by one that lets it in with the same order", async ({ dies, at, moved }) => {
    const verified = await sealFile(first, "model.txt");
    await workspaces.keepFilesPassedByRemoteChecks(project, first, verified);
    const dead = join(folder, "dead");
    const dying = `VERIFIED=${verified}\ncase " $* " in ${at}) touch '${dead}' ;; esac`;
    const everyCallOfTheDead = `[ ! -e '${dead}' ] || exit 128`;
    unwatch = watchingGit(join(folder, "watching"), {
      before: `${dies === "before" ? dying : ""}\n${everyCallOfTheDead}`,
      after: `${dies === "after" ? dying : ""}\n${everyCallOfTheDead}`,
    });
    await workspaces.integrate(project, first, verified, ROUND_OWED).catch(() => {});
    unwatch();
    expect(await readBothTrunks()).toEqual({
      here: moved.includes("here") ? verified : start,
      there: moved.includes("there") ? verified : start,
    });

    const next = new GitWorkspaces(join(folder, "workspaces"));
    for (const _time of ["first", "second"]) {
      const answered = await next.integrate(project, first, verified, ROUND_OWED);
      expect(answered).toStrictEqual({ kind: "merged", commit: verified });
      expect(await readBothTrunks()).toEqual({ here: verified, there: verified });
    }
    await expect(next.locate(project, first)).rejects.toThrow(first);
  });

  it("before it compared the files leaves a round owed to one whose files did not pass", async () => {
    const verified = await sealFile(first, "model.txt");
    unwatch = watchingGit(join(folder, "watching"), {
      before: `case "$*" in *"refs/boros/passed/"*) exit 128 ;; esac`,
    });
    await expect(workspaces.integrate(project, first, verified, ROUND_OWED)).rejects.toThrow(/for-each-ref/);
    unwatch();

    const next = new GitWorkspaces(join(folder, "workspaces"));
    expect(await next.integrate(project, first, verified, ROUND_OWED)).toStrictEqual(ROUND_OWED);
    expect(await readBothTrunks()).toEqual({ here: start, there: start });
  });
});

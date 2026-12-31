import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema, type Troubles } from "@boros/application";
import { type CommitId, StreamIdSchema } from "@boros/kernel";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { GitWorkspaces } from "../git-workspaces.ts";
import { git, gitOutput } from "../shared/git.ts";
import { commitAt, createRemote, createRepository, pushedElsewhere, watchingGit } from "../testing/index.ts";
import { REBASE_RETRIES } from "../trunk/rebase.ts";

const root = mkdtempSync(join(tmpdir(), "boros-put-on-trunk-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const first = StreamIdSchema.parse("stream-1");
const second = StreamIdSchema.parse("stream-2");
const BRANCH = `refs/heads/boros/${second}`;
const TRUNK = "refs/heads/main";

let cases = 0;
let folder: string;
let alone: ProjectConfig;
let workspaces: GitWorkspaces;
let unwatch = () => {};

beforeEach(async () => {
  folder = join(root, `case-${++cases}`);
  const repository = await createRepository(folder, { "README.md": "A shop.\n", "prices.txt": "10\n" });
  alone = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
  workspaces = new GitWorkspaces(join(folder, "workspaces"));
});

afterEach(() => {
  unwatch();
  unwatch = () => {};
});

async function sealFile(stream: typeof first, file: string, text: string, ask = 1): Promise<CommitId> {
  const { path } = await workspaces.reopen(alone, stream);
  writeFileSync(join(path, file), text);
  return workspaces.seal(alone, stream, { ask, step: 0, attempt: ask, title: `Write ${file}` });
}

async function enterTrunkFirst(file: string, text: string): Promise<CommitId> {
  const commit = await sealFile(first, file, text);
  expect(await workspaces.integrate(alone, first, commit)).toEqual({ kind: "merged", commit });
  return commit;
}

describe("a stream that is put on top of the trunk by a boros that dies right after its branch moved", () => {
  it("is answered by the next boros with the head that the dead one made, with its folder there too", async () => {
    const verified = await sealFile(second, "endpoint.txt", "GET /books\n");
    const trunk = await enterTrunkFirst("model.txt", "a book\n");
    const dead = join(folder, "dead");
    unwatch = watchingGit(join(folder, "watching"), {
      before: `[ ! -e '${dead}' ] || exit 128`,
      after: `case "$*" in *"update-ref ${BRANCH} "*) touch '${dead}' ;; esac`,
    });
    await expect(workspaces.putOnTopOfTrunk(alone, second, verified)).rejects.toThrow();
    unwatch();
    const head = await commitAt(alone.repository, BRANCH);
    expect(head).not.toBe(verified);

    const next = new GitWorkspaces(join(folder, "workspaces"));
    const answered = await next.putOnTopOfTrunk(alone, second, verified);
    expect(answered).toStrictEqual({ kind: "rebased", head, onto: trunk });
    const { path } = await next.locate(alone, second);
    expect(await gitOutput(path, ["status", "--porcelain", "--branch"])).toBe(`## boros/${second}`);
    expect(existsSync(join(path, "model.txt"))).toBe(true);
    expect(await commitAt(alone.repository, TRUNK)).toBe(trunk);
  });
});

describe("a stream that is put on top of the trunk while another order moves the same repository", () => {
  it("waits for its turn: it is judged after the reading of the trunk that began before it", async () => {
    const verified = await sealFile(second, "endpoint.txt", "GET /books\n");
    const lost = ProjectConfigSchema.parse({ ...alone, remote: { url: join(folder, "nowhere.git") } });
    const ended: string[] = [];
    let putting: Promise<unknown> = Promise.resolve();
    const pause = async () => {
      putting = patient.putOnTopOfTrunk(alone, second, verified).then(({ kind }) => ended.push(kind));
      for (let reads = 0; reads < 20; reads++) await patient.trunkFile(alone, "README.md");
    };
    const patient = new GitWorkspaces(join(folder, "workspaces"), REBASE_RETRIES, { pausesMs: [0], pause });

    await patient.trunkHead(lost).catch(() => ended.push("reading"));
    await putting;
    expect(ended).toEqual(["reading", "on_top"]);
  });
});

describe("the folder of a stream that is asked for while another order moves the same repository", () => {
  it("waits for no turn: it is found while the trunk is read", async () => {
    await sealFile(second, "endpoint.txt", "GET /books\n");
    const lost = ProjectConfigSchema.parse({ ...alone, remote: { url: join(folder, "nowhere.git") } });
    const ended: string[] = [];
    const pause = () => patient.locate(alone, second).then(() => ended.push("found"));
    const patient = new GitWorkspaces(join(folder, "workspaces"), REBASE_RETRIES, { pausesMs: [0], pause });

    await patient.trunkHead(lost).catch(() => ended.push("reading"));
    expect(ended).toEqual(["found", "reading"]);
  });
});

describe("a stream that is put on top of a trunk that the remote does not hold yet", () => {
  it("sends the remote nothing and leaves both trunks where they are, until the stream enters", async () => {
    const verified = await sealFile(second, "endpoint.txt", "GET /books\n");
    const remote = await createRemote(folder, alone.repository);
    const start = await commitAt(remote, TRUNK);
    const trunk = await enterTrunkFirst("model.txt", "a book\n");
    const kept = ProjectConfigSchema.parse({ ...alone, remote: { url: remote } });

    const outcome = await workspaces.putOnTopOfTrunk(kept, second, verified);
    const head = await workspaces.streamHead(kept, second);
    expect(outcome).toStrictEqual({ kind: "rebased", head, onto: trunk });
    expect(await workspaces.putOnTopOfTrunk(kept, second, head)).toStrictEqual({ kind: "on_top" });
    expect(await commitAt(remote, TRUNK)).toBe(start);
    expect(await commitAt(alone.repository, TRUNK)).toBe(trunk);

    expect(await workspaces.integrate(kept, second, head)).toEqual({ kind: "merged", commit: head });
    expect(await commitAt(remote, TRUNK)).toBe(head);
  });
});

describe("a stream that is put on top of a trunk that was moved back at the remote", () => {
  it("is judged against the trunk that is there now, and the owner is told of the project whose trunk went back", async () => {
    const verified = await sealFile(second, "endpoint.txt", "GET /books\n");
    const remote = await createRemote(folder, alone.repository);
    const kept = ProjectConfigSchema.parse({ ...alone, remote: { url: remote } });
    const start = await commitAt(remote, TRUNK);
    const theirs = await pushedElsewhere(folder, remote, "README.md", "Another shop.\n");
    const told: string[][] = [];
    const troubles: Troubles = { tell: ({ kind, about }, wrong) => told.push([kind, about, ...wrong]) };
    const telling = new GitWorkspaces(join(folder, "workspaces"), undefined, undefined, undefined, troubles);
    expect(await telling.trunkHead(kept)).toBe(theirs);
    await gitOutput(remote, ["update-ref", TRUNK, start]);

    expect(await telling.putOnTopOfTrunk(kept, second, verified)).toStrictEqual({ kind: "on_top" });
    expect(await telling.putOnTopOfTrunk(kept, second, verified)).toStrictEqual({ kind: "on_top" });
    expect(await commitAt(alone.repository, TRUNK)).toBe(start);
    expect(told).toEqual([
      [
        "momentary",
        "the remote of the project shop",
        `The branch main of the remote was moved back, behind where boros knew it to be: the trunk main of boros was at ${theirs} and follows it to ${start} now, and sends nothing there.`,
      ],
    ]);
  });
});

describe("a stream that was replanted and sealed nothing since", () => {
  it("is not said to be in the trunk, and what it had stays kept aside", async () => {
    const lowered = await sealFile(second, "prices.txt", "8\n");
    const trunk = await enterTrunkFirst("prices.txt", "12\n");
    await workspaces.replant(alone, second);
    await workspaces.prepare(alone, second);
    const label = { ask: 2, step: 0, attempt: 2, title: "Lower the price" };
    expect(await workspaces.seal(alone, second, label)).toBe(trunk);

    await expect(workspaces.putOnTopOfTrunk(alone, second, trunk)).rejects.toThrow(
      "The stream stream-2 was put on top of the trunk again and sealed nothing",
    );
    const kept = await git(alone.repository, ["for-each-ref", "--format=%(objectname)", "refs/boros"]);
    expect(kept.output.split("\n")).toContain(lowered);
  });
});

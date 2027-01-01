import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ForgeGaveNoAnswer, type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { type CommitId, CommitIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { GitWorkspaces } from "../../git-workspaces.ts";
import { git, gitOutput } from "../../shared/git.ts";
import {
  commitAt,
  createRemote,
  createRepository,
  pushedElsewhere,
  watchingGit,
} from "../../testing/index.ts";

const root = mkdtempSync(join(tmpdir(), "boros-offered-round-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const stream = StreamIdSchema.parse("stream-1");
const OFFERED = "refs/heads/boros/checks/stream-1";

let cases = 0;
let folder: string;
let remote: string;
let project: ProjectConfig;
let workspaces: GitWorkspaces;
let stopWatching = () => {};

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
  workspaces = new GitWorkspaces(join(folder, "workspaces"));
});

afterEach(() => stopWatching());

async function makeCommit(message: string, parents = ["main"], repository = project.repository) {
  const on = parents.flatMap((parent) => ["-p", parent]);
  const args = ["commit-tree", "main^{tree}", ...on, "-m", message];
  return CommitIdSchema.parse(await gitOutput(repository, args));
}

function findRound(candidate: CommitId): Promise<CommitId | undefined> {
  return workspaces.findOfferedRound(project, stream, candidate);
}

describe("the round of a candidate that the remote holds", () => {
  it("is found by another boros, which has only the remote and the repository to read", async () => {
    const candidate = await makeCommit("The candidate");
    await pushedElsewhere(folder, remote, "notes.txt", "from the owner\n");
    const round = await workspaces.onTrunk(project, stream, candidate);
    await workspaces.offer(project, stream, round);
    await pushedElsewhere(folder, remote, "more.txt", "from the owner\n");
    const next = new GitWorkspaces(join(folder, "workspaces"));
    expect(round).not.toBe(candidate);
    expect(await next.findOfferedRound(project, stream, candidate)).toBe(round);
  });

  it("is none when the repository of boros does not hold the commit, whatever it says it is", async () => {
    const candidate = await makeCommit("The candidate");
    const trunk = await commitAt(remote, "main");
    const message = `The candidate ${candidate} on the trunk at ${trunk}`;
    const unknown = await makeCommit(message, ["main"], remote);
    await gitOutput(remote, ["update-ref", OFFERED, unknown]);
    expect((await git(project.repository, ["cat-file", "-e", unknown])).ok).toBe(false);
    expect(await findRound(candidate)).toBeUndefined();
  });

  it("is none when the commit names another trunk than the one it stands on, says more, breaks the line, or stands on two", async () => {
    const candidate = await makeCommit("The candidate");
    const trunk = await commitAt(project.repository, "main");
    const message = `The candidate ${candidate} on the trunk at ${trunk}`;
    const standIns = [
      await makeCommit(message, [candidate]),
      await makeCommit(`${message}\n\nAnd more.`),
      await makeCommit(message.replace(" on the trunk", "\n on the trunk")),
      await makeCommit(message, ["main", candidate]),
    ];
    for (const commit of standIns) {
      await workspaces.offer(project, stream, commit);
      expect(await findRound(candidate)).toBeUndefined();
    }
    const round = await makeCommit(message);
    await workspaces.offer(project, stream, round);
    expect(await findRound(candidate)).toBe(round);
  });

  it("is read from the branch of the stream, and not from a longer name at the remote that ends with that one", async () => {
    const [candidate, other] = [await makeCommit("The candidate"), await makeCommit("Another one")];
    await workspaces.offer(project, stream, other);
    await gitOutput(remote, ["update-ref", `refs/copies/${OFFERED}`, other]);
    await gitOutput(remote, ["update-ref", "-d", OFFERED]);
    expect(await findRound(other)).toBeUndefined();
    await workspaces.offer(project, stream, candidate);
    expect(await findRound(other)).toBeUndefined();
    expect(await findRound(candidate)).toBe(candidate);
  });

  it("is looked for in the one branch of the stream, and the remote lists no other", async () => {
    const candidate = await makeCommit("The candidate");
    await workspaces.offer(project, stream, candidate);
    await workspaces.offer(project, StreamIdSchema.parse("stream-2"), candidate);
    const listed = join(folder, "listed");
    const before = `case "$*" in *" ls-remote "*) "$REAL_GIT" "$@" | tee '${listed}'; exit 0;; esac`;
    stopWatching = watchingGit(join(folder, "bin"), { before });
    expect(await findRound(candidate)).toBe(candidate);
    expect(readFileSync(listed, "utf8")).toBe(`${candidate}\t${OFFERED}\n`);
  });

  it("is none when the remote holds no commit, and git is asked about none", async () => {
    const candidate = await makeCommit("The candidate");
    await workspaces.trunkHead(project);
    const calls = join(folder, "calls");
    stopWatching = watchingGit(join(folder, "bin"), { before: `echo "$*" >> '${calls}'` });
    expect(await findRound(candidate)).toBeUndefined();
    const asked = readFileSync(calls, "utf8").trim().split("\n");
    expect(asked).toEqual([expect.stringContaining(" ls-remote ")]);
  });

  it("is not told apart from none by guessing: a remote that gives no answer fails the look as that", async () => {
    const candidate = await makeCommit("The candidate");
    await workspaces.offer(project, stream, candidate);
    const lost = "error: RPC failed; curl 56 Recv failure: Connection reset by peer";
    const before = `case "$*" in *" ls-remote "*) echo "${lost}" >&2; exit 128;; esac`;
    stopWatching = watchingGit(join(folder, "bin"), { before });
    await expect(findRound(candidate)).rejects.toThrow(
      new ForgeGaveNoAnswer(
        `The commit that the remote holds for the checks of stream-1 could not be read. Git said: ${lost}`,
      ),
    );
  });

  it("is none for a project that has no remote", async () => {
    const candidate = await makeCommit("The candidate");
    const alone = ProjectConfigSchema.parse({ ...project, remote: undefined });
    expect(await workspaces.findOfferedRound(alone, stream, candidate)).toBeUndefined();
  });
});

import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ForgeGaveNoAnswer, type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { type CommitId, CommitIdSchema, EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { GitWorkspaces } from "../../git-workspaces.ts";
import { gitOutput } from "../../shared/git.ts";
import { branchesOf, commitAt, createRemote, createRepository, watchingGit } from "../../testing/index.ts";

const root = mkdtempSync(join(tmpdir(), "boros-offer-once-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const stream = StreamIdSchema.parse("stream-1");
const round = EffectIdSchema.parse("the-first-question");
const OFFERED = "refs/heads/boros/checks/stream-1";
const LOST = "error: RPC failed; curl 56 Recv failure: Connection reset by peer";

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

async function makeCandidate(title: string): Promise<CommitId> {
  const args = ["commit-tree", "main^{tree}", "-p", "main", "-m", title];
  return CommitIdSchema.parse(await gitOutput(project.repository, args));
}

function watchCallsToRemote(after = ""): void {
  stopWatching();
  const before = `case "$*" in *" push "*) echo push >> '${join(folder, "calls")}';; esac`;
  stopWatching = watchingGit(join(folder, "bin"), { before, after });
}

function countPushes(): number {
  const calls = join(folder, "calls");
  return existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n").length : 0;
}

describe("a commit that is offered to the checks at the remote", () => {
  it.each([
    ["a stream", (commit: CommitId) => workspaces.offer(project, stream, commit)],
    ["the trunk", (commit: CommitId) => workspaces.offerTrunk(project, commit, round)],
  ])("is not sent again when the remote took it and its answer was lost, for %s", async (_whose, offer) => {
    const commit = await makeCandidate("The first");
    watchCallsToRemote(`case "$*" in *" push "*) echo "${LOST}" >&2; exit 1;; esac`);
    const lost = offer(commit);
    await expect(lost).rejects.toThrow(ForgeGaveNoAnswer);
    await expect(lost).rejects.toThrow(
      /^The remote did not take what .+ offers to its checks\. Git said: [\s\S]*curl 56/,
    );
    const taken = await branchesOf(remote, "boros/checks/*");
    expect(taken).not.toBe("");

    watchCallsToRemote();
    await offer(commit);
    expect(countPushes()).toBe(1);
    expect(await branchesOf(remote, "boros/checks/*")).toBe(taken);
  });

  it("is sent once when it is asked twice, and again after another one took its place", async () => {
    const [first, second] = [await makeCandidate("The first"), await makeCandidate("The second")];
    watchCallsToRemote();
    await workspaces.offer(project, stream, first);
    await workspaces.offer(project, stream, first);
    expect(countPushes()).toBe(1);
    await workspaces.offer(project, stream, second);
    expect(await commitAt(remote, OFFERED)).toBe(second);
    await workspaces.offer(project, stream, first);
    expect(await commitAt(remote, OFFERED)).toBe(first);
    expect(countPushes()).toBe(3);
  });

  it("is sent when only a longer name at the remote ends with that of its branch", async () => {
    const commit = await makeCandidate("The first");
    await workspaces.offer(project, StreamIdSchema.parse("stream-2"), commit);
    await gitOutput(remote, ["update-ref", `refs/copies/${OFFERED}`, commit]);
    await workspaces.offer(project, stream, commit);
    expect(await commitAt(remote, OFFERED)).toBe(commit);
  });

  it("is not sent when its branch there cannot be read, and the failure says what git said", async () => {
    const commit = await makeCandidate("The first");
    const before = `case "$*" in *" push "*) echo push >> '${join(folder, "calls")}';; *" ls-remote "*) echo "${LOST}" >&2; exit 128;; esac`;
    stopWatching = watchingGit(join(folder, "bin"), { before });
    await expect(workspaces.offer(project, stream, commit)).rejects.toThrow(
      new ForgeGaveNoAnswer(`The remote did not take what stream-1 offers to its checks. Git said: ${LOST}`),
    );
    expect(countPushes()).toBe(0);
    expect(await branchesOf(remote, "boros/checks/*")).toBe("");
  });

  it("goes to an address that looks like an option as to any address, when its branch is read", async () => {
    const commit = await makeCandidate("The first");
    const url = `--upload-pack=touch ${join(folder, "ran")}`;
    const odd = { ...project, remote: { url, branch: "main" } };
    const failure = await workspaces.offer(odd, stream, commit).catch(String);
    expect(failure).toContain("--upload-pack=touch");
    expect(existsSync(join(folder, "ran"))).toBe(false);
  });
});

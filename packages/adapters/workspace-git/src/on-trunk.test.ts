import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { type CommitId, CommitIdSchema, EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gitOutput } from "./git.ts";
import { GitWorkspaces } from "./git-workspaces.ts";
import { REBASE_RETRIES } from "./rebase.ts";
import {
  commitAt,
  createRemote,
  createRepository,
  fileAt,
  messageAt,
  parentsIn,
  pushedElsewhere,
  watchingGit,
} from "./testing/index.ts";

/** Each of these tests runs a real git a few dozen times, beside the whole suite. */
vi.setConfig({ testTimeout: 30_000 });

const root = mkdtempSync(join(tmpdir(), "boros-on-trunk-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const stream = StreamIdSchema.parse("stream-1");
const BRANCH = "refs/heads/boros/stream-1";
const MESSAGE = "What the checks at the remote judge: these files on this trunk";
const AUTHOR_AND_COMMITTER = "boros <boros@localhost>\nboros <boros@localhost>";
type Dates = { readonly written: string; readonly committed: string };
const DATES_OF_CANDIDATE: Dates = {
  written: "2001-02-03T04:05:06+02:00",
  committed: "2002-03-04T05:06:07-03:00",
};
const DATES_OF_OTHER_CANDIDATE: Dates = {
  written: "2003-04-05T06:07:08+01:00",
  committed: "2004-05-06T07:08:09-04:00",
};
const DATES_OF_TRUNK: Dates = {
  written: "2005-06-07T08:09:10+05:30",
  committed: "2006-07-08T09:10:11-02:00",
};

let cases = 0;
let folder: string;
let remote: string;
let project: ProjectConfig;
let workspaces: GitWorkspaces;
/** Takes away the program that a test put before git. */
let unwatch = () => {};

beforeEach(async () => {
  folder = join(root, `case-${++cases}`);
  const repository = await createRepository(folder, { "README.md": "A shop.\n", "prices.txt": "10\n" });
  remote = await createRemote(folder, repository);
  project = ProjectConfigSchema.parse({
    id: "shop",
    organization: "acme",
    repository,
    remote: { url: remote },
  });
  workspaces = new GitWorkspaces(join(folder, "workspaces"));
});

afterEach(() => unwatch());

async function sameCommitSaying(
  repository: string,
  commit: string,
  message: string,
  { written, committed }: Dates,
): Promise<CommitId> {
  const made = ["commit-tree", `${commit}^{tree}`, "-p", `${commit}^`, "-m", message];
  const dated = { GIT_AUTHOR_DATE: written, GIT_COMMITTER_DATE: committed };
  return CommitIdSchema.parse(await gitOutput(repository, made, undefined, dated));
}

/**
 * The candidate of a stream that wrote one file, made again with dates of its own: what a round
 * takes bears the date of the trunk, which is the moment the test started.
 */
async function candidateWith(file: string, content: string, of = project): Promise<CommitId> {
  const { path } = await workspaces.prepare(of, stream);
  writeFileSync(join(path, file), content);
  const taken = await workspaces.candidate(of, stream, EffectIdSchema.parse("round-1"));
  return sameCommitSaying(of.repository, taken.commit, "The candidate", DATES_OF_CANDIDATE);
}

async function trunkMovedWithDatesOfItsOwn(file: string, content: string): Promise<string> {
  const pushed = await pushedElsewhere(folder, remote, file, content);
  const moved = await sameCommitSaying(remote, pushed, "Other work", DATES_OF_TRUNK);
  await gitOutput(remote, ["update-ref", "refs/heads/main", moved]);
  return moved;
}

function datesOf(repository: string, commit: string): Promise<string> {
  return gitOutput(repository, ["log", "-1", "--format=%aI%n%cI", commit]);
}

function authorAndCommitterOf(repository: string, commit: string): Promise<string> {
  return gitOutput(repository, ["log", "-1", "--format=%an <%ae>%n%cn <%ce>", commit]);
}

function refsOf(repository: string): Promise<string> {
  return gitOutput(repository, ["for-each-ref", "--format=%(refname) %(objectname)"]);
}

describe("a candidate put on the trunk as it is now", () => {
  it("asks a remote that does not answer again as it was told to", async () => {
    const candidate = await candidateWith("model.txt", "a book\n");
    const made: number[] = [];
    const counted = { pausesMs: [7, 9], pause: async (ms: number) => void made.push(ms) };
    const patient = new GitWorkspaces(join(folder, "workspaces"), REBASE_RETRIES, counted);
    const lost = ProjectConfigSchema.parse({ ...project, remote: { url: join(folder, "nowhere.git") } });

    await expect(patient.onTrunk(lost, stream, candidate)).rejects.toThrow(/could not be read/);
    expect(made).toEqual([7, 9]);
  });

  it("is one commit on what the remote holds, read first, with the files of both, the dates of the trunk and no name", async () => {
    const candidate = await candidateWith("model.txt", "a book\n");
    const branch = await commitAt(project.repository, BRANCH);
    const theirs = await trunkMovedWithDatesOfItsOwn("notes.txt", "from the owner\n");
    const answer = await workspaces.onTrunk(project, stream, candidate);

    expect(await parentsIn(project.repository, `${answer}^!`)).toEqual([[answer, theirs]]);
    expect(await commitAt(project.repository, "refs/heads/main")).toBe(theirs);
    expect(await fileAt(project.repository, answer, "model.txt")).toBe("a book");
    expect(await fileAt(project.repository, answer, "notes.txt")).toBe("from the owner");
    expect(await fileAt(project.repository, answer, "README.md")).toBe("A shop.");
    expect(await datesOf(project.repository, answer)).toBe(
      `${DATES_OF_TRUNK.written}\n${DATES_OF_TRUNK.committed}`,
    );
    expect(await messageAt(project.repository, answer)).toBe(MESSAGE);
    expect(await authorAndCommitterOf(project.repository, answer)).toBe(AUTHOR_AND_COMMITTER);

    // Asked again, as after a crash: the same commit, and no name was written for it.
    const refs = await refsOf(project.repository);
    expect(await workspaces.onTrunk(project, stream, candidate)).toBe(answer);
    expect(await refsOf(project.repository)).toBe(refs);
    expect(refs).not.toContain(answer);
    expect(await commitAt(project.repository, BRANCH)).toBe(branch);
  });

  it("is one commit on a trunk that did not move, also when the candidate stands on several sealed commits", async () => {
    const { repository } = project;
    const trunk = await commitAt(repository, "refs/heads/main");
    for (const ask of [1, 2]) {
      const { path } = await workspaces.reopen(project, stream);
      writeFileSync(join(path, `step-${ask}.txt`), "done\n");
      await workspaces.seal(project, stream, { ask, step: ask - 1, attempt: 1, title: `Do the step ${ask}` });
    }
    const branch = await commitAt(repository, BRANCH);
    const candidate = await candidateWith("model.txt", "a book\n");
    const refs = await refsOf(repository);
    const answer = await workspaces.onTrunk(project, stream, candidate);

    expect(await parentsIn(repository, `main..${candidate}`)).toHaveLength(3);
    expect(await parentsIn(repository, `main..${answer}`)).toEqual([[answer, trunk]]);
    expect(await commitAt(repository, `${answer}^{tree}`)).toBe(
      await commitAt(repository, `${candidate}^{tree}`),
    );
    expect(await datesOf(repository, answer)).toBe(await datesOf(repository, trunk));
    expect(await messageAt(repository, answer)).toBe(MESSAGE);
    expect(await refsOf(repository)).toBe(refs);
    expect(refs).not.toContain(answer);
    expect(await commitAt(repository, BRANCH)).toBe(branch);
  });

  it("bears the dates of the trunk of the project, also when the repository is at another branch", async () => {
    const { repository } = project;
    const candidate = await candidateWith("model.txt", "a book\n");
    const trunk = await commitAt(repository, "refs/heads/main");
    await gitOutput(repository, ["update-ref", "refs/heads/another", candidate]);
    await gitOutput(repository, ["symbolic-ref", "HEAD", "refs/heads/another"]);
    const answer = await workspaces.onTrunk(project, stream, candidate);

    expect(await datesOf(repository, answer)).toBe(await datesOf(repository, trunk));
    expect(await datesOf(repository, answer)).not.toBe(await datesOf(repository, candidate));
  });

  it("is the same commit for two candidates that differ in message and dates and not in files", async () => {
    const candidate = await candidateWith("model.txt", "a book\n");
    const other = await sameCommitSaying(
      project.repository,
      candidate,
      "The candidate of a later round",
      DATES_OF_OTHER_CANDIDATE,
    );
    expect(other).not.toBe(candidate);

    const unmoved = await workspaces.onTrunk(project, stream, candidate);
    expect(await workspaces.onTrunk(project, stream, other)).toBe(unmoved);
    await trunkMovedWithDatesOfItsOwn("notes.txt", "from the owner\n");
    const moved = await workspaces.onTrunk(project, stream, candidate);
    expect(await workspaces.onTrunk(project, stream, other)).toBe(moved);
    expect(moved).not.toBe(unmoved);
  });

  it("is the candidate itself when it and the remote changed the same lines", async () => {
    const candidate = await candidateWith("README.md", "A shop of books.\n");
    await pushedElsewhere(folder, remote, "README.md", "A shop, with maps.\n");
    expect(await workspaces.onTrunk(project, stream, candidate)).toBe(candidate);
  });

  it("is on the trunk of boros for a project that has no remote", async () => {
    const alone = ProjectConfigSchema.parse({ ...project, remote: undefined });
    const candidate = await candidateWith("model.txt", "a book\n", alone);
    const other = await gitOutput(alone.repository, [
      "commit-tree",
      "main^{tree}",
      "-p",
      "main",
      "-m",
      "Other work",
    ]);
    await gitOutput(alone.repository, ["update-ref", "refs/heads/main", other]);
    const answer = await workspaces.onTrunk(alone, stream, candidate);
    expect(await parentsIn(alone.repository, `${answer}^!`)).toEqual([[answer, other]]);
  });

  it("fails with what git said, when git could not merge the two for another reason than a clash", async () => {
    const candidate = await candidateWith("model.txt", "a book\n");
    const theirs = await pushedElsewhere(folder, remote, "notes.txt", "from the owner\n");
    unwatch = watchingGit(join(folder, "watching"), {
      before: 'case "$5" in merge-tree) echo "fatal: failure to merge" >&2; exit 128 ;; esac',
    });
    await expect(workspaces.onTrunk(project, stream, candidate)).rejects.toThrow(
      new RegExp(
        `^The candidate ${candidate} could not be put on ${theirs}\\. Git said: fatal: failure to merge$`,
      ),
    );
  });
});

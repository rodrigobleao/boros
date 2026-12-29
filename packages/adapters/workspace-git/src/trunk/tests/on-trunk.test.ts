import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { type CommitId, CommitIdSchema, EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GitWorkspaces } from "../../git-workspaces.ts";
import { gitOutput } from "../../shared/git.ts";
import {
  commitAt,
  createRemote,
  createRepository,
  fileAt,
  messageAt,
  parentsIn,
  pushedElsewhere,
  watchingGit,
} from "../../testing/index.ts";
import { REBASE_RETRIES } from "../rebase.ts";

/** Each of these tests runs a real git a few dozen times, beside the whole suite. */
vi.setConfig({ testTimeout: 30_000 });

const root = mkdtempSync(join(tmpdir(), "boros-on-trunk-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const stream = StreamIdSchema.parse("stream-1");
const BRANCH = "refs/heads/boros/stream-1";
/** Dates long past, and not the same, so that a commit made now that bears them took them from the candidate. */
const WRITTEN = "2001-02-03T04:05:06+02:00";
const COMMITTED = "2002-03-04T05:06:07-03:00";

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

/**
 * The candidate of a stream that wrote one file, made again with dates of its own: what a round
 * takes bears the date of the trunk, which is the moment the test started.
 */
async function candidateWith(file: string, content: string, of = project): Promise<CommitId> {
  const { path } = await workspaces.prepare(of, stream);
  writeFileSync(join(path, file), content);
  const taken = await workspaces.candidate(of, stream, EffectIdSchema.parse("round-1"));
  const made = ["commit-tree", `${taken.commit}^{tree}`, "-p", `${taken.commit}^`, "-m", "The candidate"];
  const dated = { GIT_AUTHOR_DATE: WRITTEN, GIT_COMMITTER_DATE: COMMITTED };
  return CommitIdSchema.parse(await gitOutput(of.repository, made, undefined, dated));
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

  it("is one commit on what the remote holds, read first, with the files of both, the dates of the candidate and no name", async () => {
    const candidate = await candidateWith("model.txt", "a book\n");
    const branch = await commitAt(project.repository, BRANCH);
    const theirs = await pushedElsewhere(folder, remote, "notes.txt", "from the owner\n");
    const answer = await workspaces.onTrunk(project, stream, candidate);

    expect(await parentsIn(project.repository, `${answer}^!`)).toEqual([[answer, theirs]]);
    expect(await commitAt(project.repository, "refs/heads/main")).toBe(theirs);
    expect(await fileAt(project.repository, answer, "model.txt")).toBe("a book");
    expect(await fileAt(project.repository, answer, "notes.txt")).toBe("from the owner");
    expect(await fileAt(project.repository, answer, "README.md")).toBe("A shop.");
    const dates = await gitOutput(project.repository, ["log", "-1", "--format=%aI%n%cI", answer]);
    expect(dates).toBe(`${WRITTEN}\n${COMMITTED}`);
    expect(await messageAt(project.repository, answer)).toBe(
      `The candidate ${candidate} on the trunk at ${theirs}`,
    );

    // Asked again, as after a crash: the same commit, and no name was written for it.
    const refs = await refsOf(project.repository);
    expect(await workspaces.onTrunk(project, stream, candidate)).toBe(answer);
    expect(await refsOf(project.repository)).toBe(refs);
    expect(refs).not.toContain(answer);
    expect(await commitAt(project.repository, BRANCH)).toBe(branch);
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

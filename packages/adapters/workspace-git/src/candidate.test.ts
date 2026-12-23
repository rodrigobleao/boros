import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { git, gitOutput } from "./git.ts";
import { GitWorkspaces } from "./git-workspaces.ts";
import {
  commitAt,
  commitLikeARun,
  createRemote,
  createRepository,
  fileAt,
  messageAt,
  subjectsOf,
} from "./testing/index.ts";

/** Each of these tests runs a real git a few dozen times, beside the rest of the suite. */
vi.setConfig({ testTimeout: 30_000 });

const root = mkdtempSync(join(tmpdir(), "boros-candidate-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const stream = StreamIdSchema.parse("stream-1");
const other = StreamIdSchema.parse("stream-0");
const round = EffectIdSchema.parse("round-1");
const next = EffectIdSchema.parse("round-2");
const label = { ask: 1, step: 0, attempt: 1, title: "Add the book model" };
const KEPT = "refs/boros/candidate/boros/stream-1";

let cases = 0;
let remote: string;
let project: ProjectConfig;
let workspaces: GitWorkspaces;

beforeEach(async () => {
  const folder = join(root, `case-${++cases}`);
  const repository = await createRepository(folder, { "README.md": "A shop.\n", ".gitignore": "*.log\n" });
  remote = await createRemote(folder, repository);
  project = ProjectConfigSchema.parse({
    id: "shop",
    organization: "acme",
    repository,
    remote: { url: remote },
  });
  workspaces = new GitWorkspaces(join(folder, "workspaces"));
});

/** The files that a commit holds, one for each line. */
function filesOf(commit: string): Promise<string> {
  return gitOutput(project.repository, ["ls-tree", "-r", "--name-only", commit]);
}

/** A workspace in which a run wrote one file. */
async function worked(of = stream): Promise<string> {
  const { path } = await workspaces.prepare(project, of);
  writeFileSync(join(path, "model.txt"), "a book\n");
  return path;
}

describe("what a gate writes in the workspace after the round took its candidate", () => {
  it("is in nothing that the round reads, is not sealed, and is gone once the step is sealed", async () => {
    const path = await worked();
    const { commit, patch } = await workspaces.candidate(project, stream, round);
    writeFileSync(join(path, "written-by-a-gate.txt"), "nobody was shown this\n");
    writeFileSync(join(path, "model.txt"), "a book, changed by a gate\n");
    mkdirSync(join(path, "reports", "nested"), { recursive: true });
    writeFileSync(join(path, "reports", "coverage.txt"), "all of it\n");
    await gitOutput(join(path, "reports", "nested"), ["init", "--quiet"]);
    writeFileSync(join(path, "installed.log"), "what the project ignores\n");

    const tree = await workspaces.export(project, stream, commit);
    await workspaces.offer(project, stream, commit);
    const sealed = await workspaces.seal(project, stream, label);

    expect(readFileSync(patch, "utf8")).not.toContain("written-by-a-gate.txt");
    expect(readFileSync(patch, "utf8")).toContain("+a book\n");
    expect(existsSync(join(tree, "written-by-a-gate.txt"))).toBe(false);
    expect(readFileSync(join(tree, "model.txt"), "utf8")).toBe("a book\n");
    expect(await commitAt(remote, "refs/heads/boros/checks/stream-1")).toBe(commit);
    expect(await filesOf(commit)).toBe(".gitignore\nREADME.md\nmodel.txt");
    expect(await filesOf(sealed)).toBe(".gitignore\nREADME.md\nmodel.txt");
    expect(await fileAt(project.repository, sealed, "model.txt")).toBe("a book");
    expect(await commitAt(project.repository, "boros/stream-1")).toBe(sealed);
    // The workspace holds the sealed commit and nothing else, besides what the project ignores.
    expect(await gitOutput(path, ["status", "--porcelain"])).toBe("");
    expect(readFileSync(join(path, "model.txt"), "utf8")).toBe("a book\n");
    expect(existsSync(join(path, "written-by-a-gate.txt"))).toBe(false);
    expect(existsSync(join(path, "reports"))).toBe(false);
    expect(readFileSync(join(path, "installed.log"), "utf8")).toBe("what the project ignores\n");
  });
});

describe("the candidate of a round of gates", () => {
  it("is a commit of what the workspace holds, on top of the last commit, that names its round", async () => {
    await worked();
    const { commit } = await workspaces.candidate(project, stream, round);

    expect(await filesOf(commit)).toBe(".gitignore\nREADME.md\nmodel.txt");
    expect(await commitAt(project.repository, `${commit}~1`)).toBe(
      await commitAt(project.repository, "main"),
    );
    expect(await messageAt(project.repository, commit)).toBe(
      "The candidate of boros/stream-1\n\nBoros-Round: round-1",
    );
  });

  it("is kept by the repository under a name of its own, and is part of no branch", async () => {
    await worked();
    const { commit } = await workspaces.candidate(project, stream, round);

    expect(await commitAt(project.repository, KEPT)).toBe(commit);
    expect(await gitOutput(project.repository, ["branch", "--contains", commit])).toBe("");
  });

  it("is the same one when the round asks again, whatever was written in the workspace since", async () => {
    const path = await worked();
    const first = await workspaces.candidate(project, stream, round);
    writeFileSync(join(path, "model.txt"), "another book\n");
    rmSync(first.patch);

    const again = await workspaces.candidate(project, stream, round);
    expect(again).toEqual(first);
    expect(await fileAt(project.repository, again.commit, "model.txt")).toBe("a book");
    // The file of what it changes is written again, from the commit and not from the workspace.
    expect(readFileSync(again.patch, "utf8")).toContain("+a book\n");
    expect(readFileSync(again.patch, "utf8")).not.toContain("another book");
  });

  it("is a new one for a new round, which holds the work as it is then and takes the place of the one before", async () => {
    const path = await worked();
    const first = await workspaces.candidate(project, stream, round);
    writeFileSync(join(path, "model.txt"), "another book\n");

    const second = await workspaces.candidate(project, stream, next);
    expect(second.commit).not.toBe(first.commit);
    expect(await fileAt(project.repository, second.commit, "model.txt")).toBe("another book");
    expect(readFileSync(second.patch, "utf8")).toContain("+another book\n");
    expect(await commitAt(project.repository, KEPT)).toBe(second.commit);
    expect(await commitAt(project.repository, `${second.commit}~1`)).toBe(
      await commitAt(project.repository, "main"),
    );
  });

  it("is told from the one of a round whose name only starts the same", async () => {
    const path = await worked();
    const first = await workspaces.candidate(project, stream, EffectIdSchema.parse("round-10"));
    writeFileSync(join(path, "model.txt"), "another book\n");

    const second = await workspaces.candidate(project, stream, round);
    expect(second.commit).not.toBe(first.commit);
  });

  it("is never the one of another stream, though both name the same round", async () => {
    await worked(other);
    const theirs = await workspaces.candidate(project, other, round);
    const path = await worked();
    writeFileSync(join(path, "mine.txt"), "of this stream\n");

    const mine = await workspaces.candidate(project, stream, round);
    expect(mine.commit).not.toBe(theirs.commit);
    expect(await fileAt(project.repository, mine.commit, "mine.txt")).toBe("of this stream");
    expect(await commitAt(project.repository, "refs/boros/candidate/boros/stream-0")).toBe(theirs.commit);
  });

  it("is a commit of its own also when the workspace holds nothing loose", async () => {
    await worked();
    const sealed = await workspaces.seal(project, stream, label);

    const { commit, patch } = await workspaces.candidate(project, stream, round);
    expect(commit).not.toBe(sealed);
    expect(await commitAt(project.repository, `${commit}~1`)).toBe(sealed);
    expect(await commitAt(project.repository, `${commit}^{tree}`)).toBe(
      await commitAt(project.repository, `${sealed}^{tree}`),
    );
    expect(readFileSync(patch, "utf8")).toContain("+a book\n");
  });

  it("holds a file that the project ignores and still tracks, and no other that it ignores", async () => {
    const path = await worked();
    writeFileSync(join(path, "kept.log"), "tracked all the same\n");
    await gitOutput(path, ["add", "--force", "kept.log"]);
    await commitLikeARun(path, "Keep the log");
    writeFileSync(join(path, "kept.log"), "changed\n");
    writeFileSync(join(path, "other.log"), "ignored and not tracked\n");

    const { commit } = await workspaces.candidate(project, stream, round);
    expect(await filesOf(commit)).toBe(".gitignore\nREADME.md\nkept.log\nmodel.txt");
    expect(await fileAt(project.repository, commit, "kept.log")).toBe("changed");
  });

  it("bears the date of the last commit of the stream, so the same work in the same round is the same commit", async () => {
    const path = await worked();
    await workspaces.seal(project, stream, label);
    // The last commit is given a date of long ago, so that it is not the date of this very second.
    const long = {
      GIT_AUTHOR_DATE: "2020-01-02T03:04:05+00:00",
      GIT_COMMITTER_DATE: "2021-06-07T08:09:10+00:00",
    };
    await gitOutput(path, ["commit", "--quiet", "--amend", "--no-edit", "--reset-author"], undefined, long);
    writeFileSync(join(path, "model.txt"), "another book\n");

    const { commit } = await workspaces.candidate(project, stream, round);
    // The instant, in seconds: how git writes a date out is not the same in every git.
    const committed = Date.parse(long.GIT_COMMITTER_DATE) / 1000;
    expect(await gitOutput(project.repository, ["log", "-1", "--format=%at %ct", commit])).toBe(
      `${committed} ${committed}`,
    );
    // A boros that died before the repository kept the candidate takes it again, and it is the same.
    await gitOutput(project.repository, ["update-ref", "-d", KEPT]);
    expect((await workspaces.candidate(project, stream, round)).commit).toBe(commit);
  });

  it("leaves the workspace, its index and its branch as they were, and no index of its own behind", async () => {
    const path = await worked();
    writeFileSync(join(path, "prices.txt"), "12\n");
    // What the run had told git to commit stays told, and what it had not stays untold.
    await gitOutput(path, ["add", "prices.txt"]);
    const before = await gitOutput(path, ["rev-parse", "HEAD"]);

    await workspaces.candidate(project, stream, round);
    expect(await gitOutput(path, ["rev-parse", "HEAD"])).toBe(before);
    expect(await commitAt(project.repository, "boros/stream-1")).toBe(before);
    expect(await gitOutput(path, ["status", "--porcelain"])).toBe("A  prices.txt\n?? model.txt");
    const data = await gitOutput(path, ["rev-parse", "--absolute-git-dir"]);
    expect(existsSync(join(data, "candidate.index"))).toBe(false);
  });

  it("is taken although a git that was killed left its lock behind", async () => {
    const path = await worked();
    const data = await gitOutput(path, ["rev-parse", "--absolute-git-dir"]);
    writeFileSync(join(data, "candidate.index.lock"), "");

    // By the boros that takes the place of the one that died: a lock is removed the first time it works there.
    const next = new GitWorkspaces(join(root, `case-${cases}`, "workspaces"));
    const { commit } = await next.candidate(project, stream, round);
    expect(await fileAt(project.repository, commit, "model.txt")).toBe("a book");
    expect(existsSync(join(data, "candidate.index.lock"))).toBe(false);
  });

  it("needs the workspace of the stream, and says so when there is none", async () => {
    await expect(workspaces.candidate(project, stream, round)).rejects.toThrow(
      "The workspace of the stream stream-1 is missing.",
    );
  });
});

describe("a candidate that the repository keeps", () => {
  it("is forgotten once its step is sealed, so the next step commits what the workspace holds then", async () => {
    const path = await worked();
    await workspaces.candidate(project, stream, round);
    const sealed = await workspaces.seal(project, stream, label);
    expect((await git(project.repository, ["rev-parse", "--verify", "--quiet", KEPT])).ok).toBe(false);
    // Asked again with the candidate forgotten, the seal still commits once.
    expect(await workspaces.seal(project, stream, label)).toBe(sealed);
    expect(await subjectsOf(project.repository, "boros/stream-1")).toEqual([
      "Add the book model",
      "Start the project",
    ]);

    writeFileSync(join(path, "endpoint.txt"), "GET /books\n");
    const second = await workspaces.seal(project, stream, { ...label, ask: 2, step: 1 });
    expect(await fileAt(project.repository, second, "endpoint.txt")).toBe("GET /books");
  });

  it("leaves the workspace the same when the seal is asked again: what was written since is gone", async () => {
    const path = await worked();
    await workspaces.candidate(project, stream, round);
    const sealed = await workspaces.seal(project, stream, label);
    // The boros that sealed died before it cleared the workspace, or a gate wrote there since.
    writeFileSync(join(path, "written-by-a-gate.txt"), "nobody was shown this\n");
    writeFileSync(join(path, "model.txt"), "a book, changed by a gate\n");
    writeFileSync(join(path, "installed.log"), "what the project ignores\n");

    expect(await workspaces.seal(project, stream, label)).toBe(sealed);
    expect(await gitOutput(path, ["status", "--porcelain"])).toBe("");
    expect(readFileSync(join(path, "model.txt"), "utf8")).toBe("a book\n");
    expect(existsSync(join(path, "written-by-a-gate.txt"))).toBe(false);
    expect(existsSync(join(path, "installed.log"))).toBe(true);
  });

  it("is forgotten by the seal that is asked again, when the boros that sealed died before it forgot", async () => {
    const path = await worked();
    const { commit } = await workspaces.candidate(project, stream, round);
    const sealed = await workspaces.seal(project, stream, label);
    // The branch had moved, and nothing else was done.
    await gitOutput(project.repository, ["update-ref", KEPT, commit]);

    expect(await workspaces.seal(project, stream, label)).toBe(sealed);
    expect((await git(project.repository, ["rev-parse", "--verify", "--quiet", KEPT])).ok).toBe(false);
    writeFileSync(join(path, "endpoint.txt"), "GET /books\n");
    const second = await workspaces.seal(project, stream, { ...label, ask: 2, step: 1 });
    expect(await fileAt(project.repository, second, "endpoint.txt")).toBe("GET /books");
  });
});

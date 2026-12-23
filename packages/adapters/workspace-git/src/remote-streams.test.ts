import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { StreamIdSchema } from "@boros/kernel";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { gitOutput } from "./git.ts";
import { GitWorkspaces } from "./git-workspaces.ts";
import { REBASE_RETRIES } from "./rebase.ts";
import {
  commitAt,
  createRemote,
  createRepository,
  pushedElsewhere,
  receivingWith,
  subjectsOf,
} from "./testing/index.ts";

/** Each of these tests runs a real git a few dozen times, beside the whole suite. */
vi.setConfig({ testTimeout: 30_000 });

const root = mkdtempSync(join(tmpdir(), "boros-remote-streams-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const first = StreamIdSchema.parse("stream-1");
const label = { ask: 1, step: 0, attempt: 1, title: "Add the book model" };

/** A remote that did not answer is asked again at once: no test here waits for a network. */
const AT_ONCE = { pausesMs: [0], pause: async () => {} };

let cases = 0;
let folder: string;
let remote: string;
let project: ProjectConfig;
let workspaces: GitWorkspaces;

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
  workspaces = new GitWorkspaces(join(folder, "workspaces"), REBASE_RETRIES, AT_ONCE);
});

/** Prepares the workspace of the stream, writes a file in it and seals the step. */
async function work(file: string, content: string) {
  const { path } = await workspaces.prepare(project, first);
  writeFileSync(join(path, file), content);
  return workspaces.seal(project, first, label);
}

describe("a stream of a project that is kept somewhere else", () => {
  it("starts from what the remote holds now", async () => {
    const theirs = await pushedElsewhere(folder, remote, "notes.txt", "from the owner");

    const { path } = await workspaces.prepare(project, first);
    expect(readFileSync(join(path, "notes.txt"), "utf8")).toBe("from the owner");
    expect(await commitAt(project.repository, "main")).toBe(theirs);
  });

  it("keeps the start it had when its workspace is made again, whatever the remote got since", async () => {
    const { path } = await workspaces.prepare(project, first);
    const start = await commitAt(project.repository, "main");
    await pushedElsewhere(folder, remote, "notes.txt", "from the owner");
    rmSync(path, { recursive: true, force: true });

    await workspaces.prepare(project, first);
    expect(await commitAt(project.repository, "main")).toBe(start);
    expect(existsSync(join(path, "notes.txt"))).toBe(false);
  });

  it("enters the remote, and the trunk of boros follows", async () => {
    const commit = await work("model.txt", "a book");

    expect(await workspaces.integrate(project, first, commit)).toEqual({ kind: "merged", commit });
    expect(await commitAt(remote, "main")).toBe(commit);
    expect(await commitAt(project.repository, "main")).toBe(commit);
  });

  it("answers the same when the order is given again", async () => {
    const commit = await work("model.txt", "a book");
    await workspaces.integrate(project, first, commit);

    expect(await workspaces.integrate(project, first, commit)).toEqual({ kind: "merged", commit });
    expect(await subjectsOf(remote, "main")).toEqual(["Add the book model", "Start the project"]);
  });

  it("goes on top of what the remote got since it started, and back to the gates", async () => {
    const verified = await work("model.txt", "a book");
    const theirs = await pushedElsewhere(folder, remote, "notes.txt", "from the owner");

    const outcome = await workspaces.integrate(project, first, verified);
    if (outcome.kind !== "rebased") throw new Error(`Expected a rebase, got ${outcome.kind}.`);
    expect(await commitAt(remote, "main")).toBe(theirs);
    expect(await commitAt(project.repository, "main")).toBe(theirs);
    expect(await workspaces.integrate(project, first, outcome.head)).toMatchObject({ kind: "merged" });
    expect(await subjectsOf(remote, "main")).toEqual([
      "Add the book model",
      "Change notes.txt elsewhere",
      "Start the project",
    ]);
  });

  it("reads the remote before it is put on top of a trunk that left it behind, and so goes on what the remote holds", async () => {
    const verified = await work("model.txt", "a book");
    // Another stream enters first: the trunk of boros and the remote both move, and leave this one behind.
    const second = StreamIdSchema.parse("stream-2");
    const { path } = await workspaces.prepare(project, second);
    writeFileSync(join(path, "terms.txt"), "thirty days");
    const other = await workspaces.seal(project, second, { ...label, title: "Add the terms" });
    expect(await workspaces.integrate(project, second, other)).toMatchObject({ kind: "merged" });
    // Then the owner writes to the remote, which the trunk of boros has not read yet.
    const theirs = await pushedElsewhere(folder, remote, "notes.txt", "from the owner");
    expect(await commitAt(project.repository, "main")).toBe(other);

    const outcome = await workspaces.integrate(project, first, verified);
    if (outcome.kind !== "rebased") throw new Error(`Expected a rebase, got ${outcome.kind}.`);
    // One rebase, onto what the remote holds: not onto the trunk as boros last knew it, and then again.
    expect(await commitAt(project.repository, "main")).toBe(theirs);
    expect(await gitOutput(project.repository, ["rev-parse", `${outcome.head}~1`])).toBe(theirs);
    expect(await workspaces.integrate(project, first, outcome.head)).toMatchObject({ kind: "merged" });
  });

  it("goes on top of what someone put in the remote at the moment it was sent", async () => {
    const verified = await work("model.txt", "a book");
    // The remote was read, and then someone else got in first: it moves, and takes nothing of boros.
    const theirs = await pushedElsewhere(folder, remote, "notes.txt", "from the owner", "waiting");
    const unlocked = "unset GIT_QUARANTINE_PATH GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES";
    await receivingWith(
      remote,
      `${unlocked}\ngit update-ref refs/heads/main refs/heads/waiting\nrm "$0"\nexit 1`,
    );

    const outcome = await workspaces.integrate(project, first, verified);
    if (outcome.kind !== "rebased") throw new Error(`Expected a rebase, got ${outcome.kind}.`);
    expect(await commitAt(remote, "main")).toBe(theirs);
    expect(await commitAt(project.repository, "main")).toBe(theirs);
    expect(await gitOutput(project.repository, ["rev-parse", `${outcome.head}~1`])).toBe(theirs);
    expect(await workspaces.integrate(project, first, outcome.head)).toMatchObject({ kind: "merged" });
    expect(await commitAt(remote, "main")).toBe(outcome.head);
  });

  it("says what the remote said when the remote refuses its commit, and is left as it was", async () => {
    const verified = await work("model.txt", "a book");
    const before = await commitAt(remote, "main");
    await receivingWith(remote, 'echo "Changes go through a pull request."\nexit 1');

    const refused = workspaces.integrate(project, first, verified);
    await expect(refused).rejects.toThrow(
      /^The remote did not take the commit of the stream stream-1\. Git said: [\s\S]*Changes go through a pull request\./,
    );
    expect(await commitAt(remote, "main")).toBe(before);
    expect(await commitAt(project.repository, "main")).toBe(before);
    expect(await commitAt(project.repository, "boros/stream-1")).toBe(verified);
    expect((await workspaces.locate(project, first)).path).toBe(join(folder, "workspaces", "stream-1"));
  });

  it("finds its commit there when the order is given again after the remote took it", async () => {
    const verified = await work("model.txt", "a book");
    const before = await commitAt(project.repository, "main");
    // As when boros died between the two moves: the remote has the commit, the trunk of boros not yet.
    await gitOutput(project.repository, ["push", "--quiet", remote, `${verified}:refs/heads/main`]);
    expect(await commitAt(project.repository, "main")).toBe(before);

    expect(await workspaces.integrate(project, first, verified)).toEqual({
      kind: "merged",
      commit: verified,
    });
    expect(await commitAt(project.repository, "main")).toBe(verified);
  });

  it("asks a remote that does not answer again as it was told to, when it starts and when it enters", async () => {
    const made: number[] = [];
    const counted = { pausesMs: [7, 9], pause: async (ms: number) => void made.push(ms) };
    const patient = new GitWorkspaces(join(folder, "workspaces"), REBASE_RETRIES, counted);
    const lost = ProjectConfigSchema.parse({ ...project, remote: { url: join(folder, "nowhere.git") } });

    await expect(patient.prepare(lost, first)).rejects.toThrow(/could not be read/);
    expect(made).toEqual([7, 9]);
    const verified = await work("model.txt", "a book");
    await expect(patient.integrate(lost, first, verified)).rejects.toThrow(/could not be read/);
    expect(made).toEqual([7, 9, 7, 9]);
  });

  it("stays where it is, with its work, while the remote cannot be read", async () => {
    const verified = await work("model.txt", "a book");
    const before = await commitAt(project.repository, "main");
    const lost = ProjectConfigSchema.parse({ ...project, remote: { url: join(folder, "nowhere.git") } });

    await expect(workspaces.integrate(lost, first, verified)).rejects.toThrow(
      /^The branch main of the remote could not be read\. Git said: /,
    );
    expect(await commitAt(project.repository, "main")).toBe(before);
    expect(await commitAt(project.repository, "boros/stream-1")).toBe(verified);
  });
});

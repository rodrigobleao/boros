import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { type CommitId, EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GitWorkspaces } from "../git-workspaces.ts";
import { expectOrderFailsWhenCut, whileGitFailsAt } from "../testing/cut-git.ts";
import { commitAt, createRepository, fileAt } from "../testing/index.ts";

vi.mock("node:child_process", async (actual) => ({
  ...(await actual<object>()),
  execFile: (await import("../testing/played-git.ts")).execFile,
}));

const root = mkdtempSync(join(tmpdir(), "boros-cut-git-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const first = StreamIdSchema.parse("stream-1");
const second = StreamIdSchema.parse("stream-2");
const TRUNK = "refs/heads/main";
const BRANCH = "refs/heads/boros/stream-2";
const CANDIDATE = "refs/boros/candidate/boros/stream-2";
const KEPT = "refs/boros/replanted/boros/stream-2";

let cases = 0;
let folder: string;
let project: ProjectConfig;
let workspaces: GitWorkspaces;
let start: string;

beforeEach(async () => {
  folder = join(root, `case-${++cases}`);
  const repository = await createRepository(folder, { "prices.txt": "10\n" });
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
  workspaces = new GitWorkspaces(join(folder, "workspaces"));
  start = await commitAt(repository, TRUNK);
});

async function sealFile(stream: typeof first, name: string, text: string, ask = 1): Promise<CommitId> {
  const { path } = await workspaces.reopen(project, stream);
  writeFileSync(join(path, name), text);
  return workspaces.seal(project, stream, { ask, step: 0, attempt: ask, title: `Write ${name}` });
}

async function enterTrunkFirst(name: string, text: string): Promise<CommitId> {
  const commit = await sealFile(first, name, text);
  expect(await workspaces.integrate(project, first, commit)).toEqual({ kind: "merged", commit });
  return commit;
}

const expectCutAt = (words: string, order: () => Promise<unknown>, askedIn = project.repository) =>
  expectOrderFailsWhenCut(project.repository, { words, folder: askedIn }, order);

describe("a stream on its way into the trunk, when the limit of git cuts one answer", () => {
  it("is not said to be outside the trunk, and enters when the order is given again", async () => {
    const commit = await sealFile(second, "model.txt", "a book\n");
    const words = `merge-base --is-ancestor ${start} ${commit}`;
    const enter = () => workspaces.integrate(project, second, commit);

    await expectCutAt(words, enter);
    expect(await whileGitFailsAt(words, enter)).toMatchObject({ kind: "rebased", head: commit });
    expect(await commitAt(project.repository, TRUNK)).toBe(start);
    expect(await enter()).toEqual({ kind: "merged", commit });
  });

  it("is not said to have lost the trunk to another when the move of the trunk was cut", async () => {
    const commit = await sealFile(second, "model.txt", "a book\n");
    const words = `update-ref ${TRUNK} ${commit} ${start}`;
    const enter = () => workspaces.integrate(project, second, commit);

    await expectCutAt(words, enter);
    expect(await whileGitFailsAt(words, enter)).toMatchObject({ kind: "rebased", head: commit });
    expect(await commitAt(project.repository, TRUNK)).toBe(start);
    expect(await enter()).toEqual({ kind: "merged", commit });
  });

  it("does not give up the work that is only kept aside", async () => {
    const lowered = await sealFile(second, "prices.txt", "8\n");
    const trunk = await enterTrunkFirst("prices.txt", "12\n");
    await workspaces.replant(project, second);
    await workspaces.prepare(project, second);
    const label = { ask: 2, step: 0, attempt: 2, title: "Lower the price" };
    expect(await workspaces.seal(project, second, label)).toBe(trunk);
    const enter = () => workspaces.integrate(project, second, trunk);

    await expectCutAt(`rev-parse ${KEPT}`, enter);
    expect(await commitAt(project.repository, KEPT)).toBe(lowered);
    const merged = { kind: "merged", commit: trunk };
    expect(await whileGitFailsAt(`rev-parse ${KEPT}`, enter)).toEqual(merged);
  });

  it("is not said to be on no trunk commit that boros put it on", async () => {
    const verified = await sealFile(second, "model.txt", "a book\n");
    const trunk = await enterTrunkFirst("maps.txt", "a map\n");
    const enter = () => workspaces.integrate(project, second, verified);
    const rebased = await enter();
    const head = await commitAt(project.repository, BRANCH);
    expect(rebased).toStrictEqual({ kind: "rebased", head, onto: trunk });
    const words = `merge-base --octopus ${verified} ${head} ${TRUNK}`;

    await expectCutAt(words, enter, join(folder, "workspaces", second));
    expect(await whileGitFailsAt(words, enter)).toStrictEqual({ kind: "rebased", head });
    expect(await enter()).toStrictEqual(rebased);
  });
});

describe("the workspace of a stream, when the limit of git cuts one answer", () => {
  it("is not made for a stream that has no branch when the folder was lost and the branch is there", async () => {
    const sealed = await sealFile(second, "model.txt", "a book\n");
    rmSync(join(folder, "workspaces"), { recursive: true });
    const words = `rev-parse ${BRANCH}`;
    const open = () => workspaces.prepare(project, second);

    await expectCutAt(words, open);
    await expect(whileGitFailsAt(words, open)).rejects.toThrow(/^git worktree add -b boros\/stream-2 /);
    const { path } = await open();
    expect(readFileSync(join(path, "model.txt"), "utf8")).toBe("a book\n");
    expect(await commitAt(project.repository, BRANCH)).toBe(sealed);
  });

  it("is not taken for the candidate that the last round was given", async () => {
    const { path } = await workspaces.prepare(project, second);
    writeFileSync(join(path, "model.txt"), "judged\n");
    await workspaces.candidate(project, second, EffectIdSchema.parse("round-1"));
    writeFileSync(join(path, "model.txt"), "written since\n");
    const words = `rev-parse ${CANDIDATE}^{tree}`;
    const renew = (round: string) => () =>
      workspaces.renewCandidate(project, second, EffectIdSchema.parse(round));

    await expectCutAt(words, renew("round-2"));
    expect(await fileAt(project.repository, await renew("round-2")(), "model.txt")).toBe("judged");
    const read = await whileGitFailsAt(words, renew("round-3"));
    expect(await fileAt(project.repository, read, "model.txt")).toBe("written since");
  });
});

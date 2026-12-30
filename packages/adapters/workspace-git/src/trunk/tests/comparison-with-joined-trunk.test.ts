import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { type CommitId, CommitIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { GitWorkspaces } from "../../git-workspaces.ts";
import { gitOutput } from "../../shared/git.ts";
import { commitAt, createRepository } from "../../testing/index.ts";

const root = mkdtempSync(join(tmpdir(), "boros-joined-trunk-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const stream = StreamIdSchema.parse("stream-1");
const TRUNK = "refs/heads/main";

let cases = 0;
let project: ProjectConfig;
let workspaces: GitWorkspaces;
let start: CommitId;

beforeEach(async () => {
  const folder = join(root, `case-${++cases}`);
  const repository = await createRepository(folder, { "README.md": "A shop.\n" });
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
  workspaces = new GitWorkspaces(join(folder, "workspaces"));
  start = CommitIdSchema.parse(await commitAt(repository, TRUNK));
  await workspaces.prepare(project, stream);
});

async function compareAfter(...known: CommitId[]) {
  const compared = await workspaces.compareWithTrunk(project, stream, known);
  if (compared.kind !== "compared") throw new Error("There was nothing to compare from.");
  return compared;
}

async function commitWithFilesOfStart(day: string, message: string, ...parents: string[]): Promise<CommitId> {
  const under = parents.flatMap((parent) => ["-p", parent]);
  const made = ["commit-tree", `${start}^{tree}`, ...under, "-m", message];
  const dated = { GIT_COMMITTER_DATE: `${day}T12:00:00Z` };
  return CommitIdSchema.parse(await gitOutput(project.repository, made, undefined, dated));
}

describe("a trunk that joined two sides, neither of which grew from the other", () => {
  const BRANCH = "refs/heads/boros/stream-1";
  const DAY = "2026-02-02";
  let side: CommitId;
  let main: CommitId;
  let merge: CommitId;

  beforeEach(async () => {
    side = await commitWithFilesOfStart(DAY, "On the side", start);
    main = await commitWithFilesOfStart(DAY, "On the main line", start);
    merge = await commitWithFilesOfStart("2026-03-03", "Join them", main, side);
    await gitOutput(project.repository, ["update-ref", TRUNK, merge]);
  });

  it("brings back neither what is known nor what the work stands on, whichever side each is on", async () => {
    const joined = [{ commit: merge, title: "Join them", paths: [] }];
    await gitOutput(project.repository, ["update-ref", BRANCH, side]);
    expect((await compareAfter(main)).entries).toEqual(joined);
    expect((await compareAfter()).entries.map(({ commit }) => commit)).toEqual([main, merge]);

    await gitOutput(project.repository, ["update-ref", BRANCH, main]);
    expect((await compareAfter(side)).entries).toEqual(joined);
    expect((await compareAfter()).entries.map(({ commit }) => commit)).toEqual([side, merge]);
  });

  it("starts from one commit of two sides that the trunk joined, in whatever order they are given", async () => {
    const one = await compareAfter(side, main);
    expect(await compareAfter(main, side)).toEqual(one);
    expect([side, main]).toContain(one.from);
    expect(one.entries.map(({ commit }) => commit)).toEqual([merge]);
  });

  it("brings back neither side when the work joined the two by itself", async () => {
    const own = await commitWithFilesOfStart("2026-03-04", "Join them in the stream", side, main);
    await gitOutput(project.repository, ["update-ref", BRANCH, own]);

    expect((await compareAfter()).entries.map(({ commit }) => commit)).toEqual([merge]);
  });

  it("starts from the commit that grew from the other, whatever their clocks said", async () => {
    const early = await commitWithFilesOfStart("2026-06-06", "By a fast clock", merge);
    const late = await commitWithFilesOfStart("2026-05-05", "After it", early);
    await gitOutput(project.repository, ["update-ref", TRUNK, late]);

    expect(await compareAfter(early, late)).toMatchObject({ from: late, entries: [] });
    expect(await compareAfter(late, early)).toMatchObject({ from: late, entries: [] });
  });
});

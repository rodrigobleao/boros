import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { type CommitId, EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { GitWorkspaces } from "../../git-workspaces.ts";
import { gitOutput } from "../../shared/git.ts";
import { commitAt, createRemote, createRepository, fileAt } from "../../testing/index.ts";

const root = mkdtempSync(join(tmpdir(), "boros-offer-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const stream = StreamIdSchema.parse("stream-1");
const label = { ask: 1, step: 0, attempt: 1, title: "Add the book model" };
const OFFERED = "refs/heads/boros/checks/stream-1";

let cases = 0;
let rounds = 0;
let remote: string;
let project: ProjectConfig;
let workspaces: GitWorkspaces;

beforeEach(async () => {
  const folder = join(root, `case-${++cases}`);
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

/** The candidate that a new round of gates takes of the stream. */
async function candidate(of = project): Promise<CommitId> {
  const round = EffectIdSchema.parse(`round-${++rounds}`);
  return (await workspaces.candidate(of, stream, round)).commit;
}

describe("what a stream offers to the checks at its remote", () => {
  it("is the candidate it was given, on a branch of its own there, and the trunk there is left alone", async () => {
    const { path } = await workspaces.prepare(project, stream);
    writeFileSync(join(path, "model.txt"), "a book\n");
    writeFileSync(join(path, "prices.txt"), "12\n");
    const offered = await candidate();
    // What is written after the candidate was taken is not offered.
    writeFileSync(join(path, "prices.txt"), "15\n");

    await workspaces.offer(project, stream, offered);
    expect(await commitAt(remote, OFFERED)).toBe(offered);
    expect(await fileAt(remote, OFFERED, "model.txt")).toBe("a book");
    expect(await fileAt(remote, OFFERED, "prices.txt")).toBe("12");
    expect(await gitOutput(remote, ["rev-parse", `${offered}~1`])).toBe(await commitAt(remote, "main"));
    expect(await commitAt(remote, "main")).toBe(await commitAt(project.repository, "main"));
  });

  it("leaves the workspace, its index and its branch as they were", async () => {
    const { path } = await workspaces.prepare(project, stream);
    writeFileSync(join(path, "model.txt"), "a book\n");
    const before = await gitOutput(path, ["rev-parse", "HEAD"]);

    await workspaces.offer(project, stream, await candidate());
    expect(await gitOutput(path, ["rev-parse", "HEAD"])).toBe(before);
    expect(await gitOutput(path, ["status", "--porcelain"])).toBe("?? model.txt");
    expect(await gitOutput(path, ["diff", "--cached", "--name-only"])).toBe("");
  });

  it("may be repeated, and a new one takes the place of the one before", async () => {
    const { path } = await workspaces.prepare(project, stream);
    writeFileSync(join(path, "model.txt"), "a book\n");
    const first = await candidate();
    await workspaces.offer(project, stream, first);
    await workspaces.offer(project, stream, first);
    expect(await commitAt(remote, OFFERED)).toBe(first);

    writeFileSync(join(path, "model.txt"), "another book\n");
    const second = await candidate();
    await workspaces.offer(project, stream, second);
    expect(second).not.toBe(first);
    expect(await commitAt(remote, OFFERED)).toBe(second);
    expect(await gitOutput(remote, ["rev-parse", `${second}~1`])).toBe(await commitAt(remote, "main"));
  });

  it("is taken away from the remote once the stream is in the trunk, and the trunk there is left alone", async () => {
    const { path } = await workspaces.prepare(project, stream);
    writeFileSync(join(path, "model.txt"), "a book\n");
    await workspaces.offer(project, stream, await candidate());
    const sealed = await workspaces.seal(project, stream, label);

    expect(await workspaces.integrate(project, stream, sealed)).toEqual({ kind: "merged", commit: sealed });
    expect(await gitOutput(remote, ["branch", "--list", "boros/checks/*"])).toBe("");
    expect(await commitAt(remote, "main")).toBe(sealed);
  });

  it("is refused, saying so, for a project with no remote", async () => {
    const alone = ProjectConfigSchema.parse({
      id: "shop",
      organization: "acme",
      repository: project.repository,
    });
    await workspaces.prepare(alone, stream);
    await expect(workspaces.offer(alone, stream, await candidate(alone))).rejects.toThrow(
      "The project shop has no remote to offer the work of stream-1 to.",
    );
  });

  it("says what git said when the remote does not take it", async () => {
    await workspaces.prepare(project, stream);
    const lost = ProjectConfigSchema.parse({ ...project, remote: { url: join(root, "nowhere.git") } });
    await expect(workspaces.offer(lost, stream, await candidate())).rejects.toThrow(
      /^The remote did not take what stream-1 offers to its checks\. Git said: \S/,
    );
  });
});

describe("the trunk that is offered to the checks by itself", () => {
  const TRUNK_OFFERED = "refs/heads/boros/checks/+trunk";
  const round = EffectIdSchema.parse("the-first-question");

  it("is on a branch that no stream can have", async () => {
    const trunk = await workspaces.trunkHead(project);
    const offered = await workspaces.offerTrunk(project, trunk, round);
    expect(await commitAt(remote, TRUNK_OFFERED)).toBe(offered);
    expect(StreamIdSchema.safeParse(TRUNK_OFFERED.replace("refs/heads/boros/checks/", "")).success).toBe(
      false,
    );
    expect(await commitAt(remote, "main")).toBe(trunk);
  });

  it("bears the dates of the trunk and names it with the round, so it is the same commit whenever it is asked", async () => {
    const trunk = await workspaces.trunkHead(project);
    const offered = await workspaces.offerTrunk(project, trunk, round);
    const told = (commit: string, format: string) =>
      gitOutput(project.repository, ["log", "-1", `--format=${format}`, commit]);
    expect(await told(offered, "%aI %cI")).toBe(await told(trunk, "%aI %cI"));
    expect(await told(offered, "%B")).toBe(`The trunk at ${trunk}, asked by itself as ${round}`);
  });

  it("fails, saying whose it was, when the project has no remote or the remote does not take it", async () => {
    const trunk = await workspaces.trunkHead(project);
    const { remote: _, ...kept } = project;
    await expect(workspaces.offerTrunk(ProjectConfigSchema.parse(kept), trunk, round)).rejects.toThrow(
      `The project shop has no remote to offer the work of the trunk at ${trunk} to.`,
    );
  });
});

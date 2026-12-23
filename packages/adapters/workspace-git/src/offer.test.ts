import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { StreamIdSchema } from "@boros/kernel";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { gitOutput } from "./git.ts";
import { GitWorkspaces } from "./git-workspaces.ts";
import { commitAt, createRemote, createRepository, fileAt } from "./testing/index.ts";

/** Each of these tests runs a real git a few dozen times, beside the whole suite. */
vi.setConfig({ testTimeout: 30_000 });

const root = mkdtempSync(join(tmpdir(), "boros-offer-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const stream = StreamIdSchema.parse("stream-1");
const label = { ask: 1, step: 0, attempt: 1, title: "Add the book model" };
const OFFERED = "refs/heads/boros/checks/stream-1";

let cases = 0;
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

describe("what a stream offers to the checks at its remote", () => {
  it("is what sealing would commit, on a branch of its own there, on top of the last commit", async () => {
    const { path } = await workspaces.prepare(project, stream);
    writeFileSync(join(path, "model.txt"), "a book\n");
    writeFileSync(join(path, "prices.txt"), "12\n");

    const offered = await workspaces.offer(project, stream);
    expect(await commitAt(remote, OFFERED)).toBe(offered);
    expect(await fileAt(remote, OFFERED, "model.txt")).toBe("a book");
    expect(await fileAt(remote, OFFERED, "prices.txt")).toBe("12");
    expect(await gitOutput(remote, ["rev-parse", `${offered}~1`])).toBe(await commitAt(remote, "main"));
    expect(await gitOutput(remote, ["log", "-1", "--format=%s", offered])).toBe(
      "Offered to the checks: stream-1",
    );
    expect(await commitAt(remote, "main")).toBe(await commitAt(project.repository, "main"));
  });

  it("leaves the workspace, its index and its branch as they were", async () => {
    const { path } = await workspaces.prepare(project, stream);
    writeFileSync(join(path, "model.txt"), "a book\n");
    const before = await gitOutput(path, ["rev-parse", "HEAD"]);

    await workspaces.offer(project, stream);
    expect(await gitOutput(path, ["rev-parse", "HEAD"])).toBe(before);
    expect(await gitOutput(path, ["status", "--porcelain"])).toBe("?? model.txt");
    expect(await gitOutput(path, ["diff", "--cached", "--name-only"])).toBe("");
    const data = await gitOutput(path, ["rev-parse", "--absolute-git-dir"]);
    expect(existsSync(join(data, "offer.index"))).toBe(false);
  });

  it("holds a file that the project ignores and still tracks, as the commit of the step would", async () => {
    const { path } = await workspaces.prepare(project, stream);
    writeFileSync(join(path, "kept.log"), "tracked all the same\n");
    await workspaces.seal(project, stream, label);
    writeFileSync(join(path, ".gitignore"), "*.log\n");

    const offered = await workspaces.offer(project, stream);
    expect(await fileAt(remote, offered, "kept.log")).toBe("tracked all the same");
    expect(await fileAt(remote, offered, ".gitignore")).toBe("*.log");
  });

  it("bears the date of the last commit of the stream, whoever is said to have made it and when", async () => {
    const { path } = await workspaces.prepare(project, stream);
    writeFileSync(join(path, "model.txt"), "a book\n");
    await workspaces.seal(project, stream, label);
    // The last commit is given a date of long ago, so that it is not the date of this very second.
    const long = {
      GIT_AUTHOR_DATE: "2020-01-02T03:04:05+00:00",
      GIT_COMMITTER_DATE: "2021-06-07T08:09:10+00:00",
    };
    await gitOutput(path, ["commit", "--quiet", "--amend", "--no-edit", "--reset-author"], undefined, long);
    writeFileSync(join(path, "model.txt"), "another book\n");

    const offered = await workspaces.offer(project, stream);
    const committed = "2021-06-07T08:09:10Z";
    expect(await gitOutput(remote, ["log", "-1", "--format=%aI %cI", offered])).toBe(
      `${committed} ${committed}`,
    );
    expect(await workspaces.offer(project, stream)).toBe(offered);
  });

  it("is the same commit for the same work, and another one, in its place, when the work changed", async () => {
    const { path } = await workspaces.prepare(project, stream);
    writeFileSync(join(path, "model.txt"), "a book\n");
    const first = await workspaces.offer(project, stream);
    expect(await workspaces.offer(project, stream)).toBe(first);

    writeFileSync(join(path, "model.txt"), "another book\n");
    const second = await workspaces.offer(project, stream);
    expect(second).not.toBe(first);
    expect(await commitAt(remote, OFFERED)).toBe(second);
    expect(await gitOutput(remote, ["rev-parse", `${second}~1`])).toBe(await commitAt(remote, "main"));
  });

  it("is the last commit itself when the workspace holds nothing loose", async () => {
    const { path } = await workspaces.prepare(project, stream);
    writeFileSync(join(path, "model.txt"), "a book\n");
    const sealed = await workspaces.seal(project, stream, label);
    expect(await workspaces.offer(project, stream)).toBe(sealed);
    expect(await commitAt(remote, OFFERED)).toBe(sealed);
  });

  it("is taken away from the remote once the stream is in the trunk, and the trunk there is left alone", async () => {
    const { path } = await workspaces.prepare(project, stream);
    writeFileSync(join(path, "model.txt"), "a book\n");
    await workspaces.offer(project, stream);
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
    await expect(workspaces.offer(alone, stream)).rejects.toThrow(
      "The project shop has no remote to offer the work of stream-1 to.",
    );
  });

  it("says what git said when the remote does not take it", async () => {
    await workspaces.prepare(project, stream);
    const lost = ProjectConfigSchema.parse({ ...project, remote: { url: join(root, "nowhere.git") } });
    await expect(workspaces.offer(lost, stream)).rejects.toThrow(
      /^The remote did not take what stream-1 offers to its checks\. Git said: \S/,
    );
  });
});

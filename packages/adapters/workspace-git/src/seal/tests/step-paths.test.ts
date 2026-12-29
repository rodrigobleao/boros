import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { type CommitId, type StreamId, StreamIdSchema } from "@boros/kernel";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { GitWorkspaces } from "../../git-workspaces.ts";
import { gitOutput } from "../../shared/git.ts";
import { commitAt, commitLikeARun, createRepository, messageAt } from "../../testing/index.ts";

const root = mkdtempSync(join(tmpdir(), "boros-git-step-paths-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const first = StreamIdSchema.parse("stream-1");
const second = StreamIdSchema.parse("stream-2");

let cases = 0;
let project: ProjectConfig;
let workspaces: GitWorkspaces;

beforeEach(async () => {
  const folder = join(root, `case-${++cases}`);
  const repository = await createRepository(folder, { "README.md": "A shop.\n" });
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
  workspaces = new GitWorkspaces(join(folder, "workspaces"));
});

async function sealStepWithFile(stream: StreamId, step: number, file: string): Promise<CommitId> {
  const { path } = await workspaces.reopen(project, stream);
  writeFileSync(join(path, file), "written by a run\n");
  return workspaces.seal(project, stream, { ask: step + 1, step, attempt: 1, title: `Write ${file}` });
}

describe("the paths that a step changed", () => {
  it("are counted from the commit of the step before on the branch itself, not from a newer copy of it that the run merged in", async () => {
    const before = await sealStepWithFile(first, 0, "model.txt");
    const { path } = await workspaces.prepare(project, first);
    await gitOutput(path, ["checkout", "--quiet", "-b", "side"]);
    writeFileSync(join(path, "notes.txt"), "written on the side\n");
    await gitOutput(path, ["add", "--all"]);
    await gitOutput(path, ["commit", "--quiet", "--amend", "--no-edit"], undefined, {
      GIT_COMMITTER_DATE: "2090-01-02T03:04:05+00:00",
    });
    await gitOutput(path, ["checkout", "--quiet", "boros/stream-1"]);
    await gitOutput(path, ["merge", "--quiet", "--no-ff", "-m", "Take the side in", "side"]);
    const commit = await sealStepWithFile(first, 1, "endpoint.txt");

    expect(await commitAt(project.repository, `${commit}^`)).toBe(before);
    expect(await workspaces.pathsChangedBySeal(project, first, 2)).toEqual(["endpoint.txt", "notes.txt"]);
  });

  it("are those of its own commit, and not what a run of the next step committed by itself on top of it", async () => {
    await sealStepWithFile(first, 0, "model.txt");
    const { path } = await workspaces.prepare(project, first);
    writeFileSync(join(path, "endpoint.txt"), "written by a run\n");
    await gitOutput(path, ["add", "--all"]);
    await gitOutput(path, ["commit", "--quiet", "-m", "Add the endpoint"]);

    expect(await workspaces.pathsChangedBySeal(project, first, 1)).toEqual(["model.txt"]);
    expect(await workspaces.pathsChangedBySeal(project, first, 2)).toEqual([]);
  });

  it("are counted from where the branch left the trunk, also when the trunk holds an older commit of a stream of that name", async () => {
    const entered = await sealStepWithFile(first, 0, "model.txt");
    expect(await workspaces.integrate(project, first, entered)).toEqual({ kind: "merged", commit: entered });
    const other = await sealStepWithFile(second, 0, "prices.txt");
    expect(await workspaces.integrate(project, second, other)).toEqual({ kind: "merged", commit: other });
    const commit = await sealStepWithFile(first, 1, "endpoint.txt");

    expect(await commitAt(project.repository, `${commit}^`)).toBe(other);
    expect(await workspaces.pathsChangedBySeal(project, first, 2)).toEqual(["endpoint.txt"]);
  });

  it("are none of a commit that a run made out of the commits of two steps, which stays under the step sealed again", async () => {
    const before = await sealStepWithFile(first, 0, "model.txt");
    const after = await sealStepWithFile(first, 1, "endpoint.txt");
    const messages = [
      await messageAt(project.repository, before),
      await messageAt(project.repository, after),
    ];
    const { path } = await workspaces.prepare(project, first);
    await gitOutput(path, ["reset", "--quiet", "--soft", `${before}^`]);
    await commitLikeARun(path, messages.join("\n\n"));
    const ofBothSteps = await commitAt(project.repository, "boros/stream-1");

    expect(await workspaces.pathsChangedBySeal(project, first, 1)).toEqual([]);
    expect(await workspaces.pathsChangedBySeal(project, first, 2)).toEqual([]);

    writeFileSync(join(path, "prices.txt"), "written by a run\n");
    const again = { ask: 3, step: 1, attempt: 1, title: "Write prices.txt" };
    const commit = await workspaces.seal(project, first, again);
    expect(await commitAt(project.repository, `${commit}^`)).toBe(ofBothSteps);
    expect(await workspaces.pathsChangedBySeal(project, first, 3)).toEqual(["prices.txt"]);
  });
});

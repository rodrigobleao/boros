import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectConfigSchema } from "@boros/application";
import { StreamIdSchema } from "@boros/kernel";
import { afterAll, describe, expect, it } from "vitest";
import { GitWorkspaces } from "../../git-workspaces.ts";
import { gitOutput } from "../../shared/git.ts";
import { commitAt, createRepository, messageAt } from "../../testing/index.ts";

const root = mkdtempSync(join(tmpdir(), "boros-git-seal-merged-copy-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const stream = StreamIdSchema.parse("stream-1");
const label = { ask: 1, step: 0, attempt: 1, title: "Add the model" };

describe("a run that merged a copy of the step before into its branch", () => {
  it("has its step put on the commit that boros made for the step before, not on the copy", async () => {
    const repository = await createRepository(root, { "README.md": "A shop.\n" });
    const project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
    const workspaces = new GitWorkspaces(join(root, "workspaces"));
    const { path } = await workspaces.prepare(project, stream);
    writeFileSync(join(path, "model.txt"), "a book\n");
    const before = await workspaces.seal(project, stream, label);

    const message = await messageAt(repository, before);
    const copyOfStep = ["commit-tree", `${before}^{tree}`, "-p", `${before}^`, "-m", message];
    const newerThanStep = { GIT_COMMITTER_DATE: "2090-01-01T00:00:00Z" };
    const copied = await gitOutput(path, copyOfStep, undefined, newerThanStep);
    await gitOutput(path, ["merge", "--quiet", "--no-ff", "-m", "Merge a copy of the model", copied]);
    writeFileSync(join(path, "endpoint.txt"), "GET /books\n");

    const sealed = await workspaces.seal(project, stream, { ...label, ask: 2, step: 1 });

    expect(await commitAt(repository, `${sealed}^`)).toBe(before);
  });
});

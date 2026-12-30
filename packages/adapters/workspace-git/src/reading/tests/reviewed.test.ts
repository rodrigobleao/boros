import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { type CommitId, CommitIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { GitWorkspaces } from "../../git-workspaces.ts";
import { git, gitOutput, gitOutputWithFilesAllowed } from "../../shared/git.ts";
import { branchesOf, commitAt, createRepository, fileAt } from "../../testing/index.ts";

const root = mkdtempSync(join(tmpdir(), "boros-reviewed-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const stream = StreamIdSchema.parse("stream-1");
const REVIEWED = "refs/boros/reviewed";

let cases = 0;
let folder: string;
let project: ProjectConfig;
let workspaces: GitWorkspaces;

beforeEach(async () => {
  folder = join(root, `case-${++cases}`);
  const repository = await createRepository(folder, { "README.md": "A shop.\n" });
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
  workspaces = new GitWorkspaces(join(folder, "workspaces"));
});

async function sealFirstStepHolding(content: string, attempt: number): Promise<CommitId> {
  const { path } = await workspaces.reopen(project, stream);
  writeFileSync(join(path, "model.txt"), content);
  return workspaces.seal(project, stream, { ask: attempt, step: 0, attempt, title: "Add the model" });
}

async function reviewedNames(): Promise<string[]> {
  const asked = ["for-each-ref", "--format=%(refname) %(objectname)", REVIEWED];
  return (await gitOutput(project.repository, asked)).split("\n");
}

const namesOf = (...commits: CommitId[]) => commits.map((commit) => `${REVIEWED}/${commit} ${commit}`).sort();

async function commitThatNoNameHolds(): Promise<string> {
  const made = ["commit-tree", "main^{tree}", "-p", "main", "-m", "Held by no name"];
  return gitOutput(project.repository, made);
}

async function deleteWhatNoNameHolds(): Promise<void> {
  await gitOutput(project.repository, ["reflog", "expire", "--expire=now", "--all"]);
  await gitOutput(project.repository, ["gc", "--quiet", "--prune=now"]);
}

describe("a commit that a review read", () => {
  it("is fetched by its name after the stream entered the trunk and git deleted what no name holds: the rejected one and the fix", async () => {
    const rejected = await sealFirstStepHolding("a book\n", 1);
    await workspaces.clearAndKeepReviewed(project, stream, rejected);
    await workspaces.clearAndKeepReviewed(project, stream, rejected);
    expect(await reviewedNames()).toEqual(namesOf(rejected));

    const fix = await sealFirstStepHolding("a better book\n", 2);
    await workspaces.clearAndKeepReviewed(project, stream, fix);
    expect(await reviewedNames()).toEqual(namesOf(rejected, fix));

    expect(await workspaces.integrate(project, stream, fix)).toEqual({ kind: "merged", commit: fix });
    expect(await branchesOf(project.repository, "boros/*")).toBe("");
    const unnamed = await commitThatNoNameHolds();
    await deleteWhatNoNameHolds();
    expect((await git(project.repository, ["cat-file", "-e", unnamed])).ok).toBe(false);

    const elsewhere = join(folder, "elsewhere.git");
    await gitOutput(folder, ["init", "--quiet", "--bare", elsewhere]);
    const wanted = [`${REVIEWED}/${rejected}:refs/heads/rejected`, `${REVIEWED}/${fix}:refs/heads/fix`];
    await gitOutputWithFilesAllowed(elsewhere, ["fetch", "--quiet", project.repository, ...wanted]);
    expect(await commitAt(elsewhere, "rejected")).toBe(rejected);
    expect(await fileAt(elsewhere, "rejected", "model.txt")).toBe("a book");
    expect(await commitAt(elsewhere, "fix")).toBe(fix);
    expect(await fileAt(elsewhere, "fix", "model.txt")).toBe("a better book");
  });

  it("is refused with what git said when the repository does not hold it", async () => {
    const unknown = CommitIdSchema.parse("f".repeat(40));
    await expect(workspaces.clearAndKeepReviewed(project, stream, unknown)).rejects.toThrow(
      /^git update-ref refs\/boros\/reviewed\/f{40} f{40} failed in .*project\.git: .*'refs\/boros\/reviewed\/f{40}'/,
    );
  });

  it("gets its name from the next boros when a git that was ended left the lock of that name, and the other names stay", async () => {
    const rejected = await sealFirstStepHolding("a book\n", 1);
    await workspaces.clearAndKeepReviewed(project, stream, rejected);
    const fix = await sealFirstStepHolding("a better book\n", 2);
    mkdirSync(join(project.repository, REVIEWED), { recursive: true });
    writeFileSync(join(project.repository, REVIEWED, `${fix}.lock`), "");

    const next = new GitWorkspaces(join(folder, "workspaces"));
    await next.clearAndKeepReviewed(project, stream, fix);
    expect(await reviewedNames()).toEqual(namesOf(rejected, fix));
  });
});

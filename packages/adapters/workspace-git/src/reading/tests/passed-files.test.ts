import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { type CommitId, CommitIdSchema, EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { GitWorkspaces } from "../../git-workspaces.ts";
import { commitAt, createRepository } from "../../testing/index.ts";

const root = mkdtempSync(join(tmpdir(), "boros-passed-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const stream = StreamIdSchema.parse("stream-1");
const PASSED = "refs/boros/passed/boros/stream-1";

let cases = 0;
let folder: string;
let project: ProjectConfig;
let workspaces: GitWorkspaces;
let candidate: CommitId;

beforeEach(async () => {
  folder = join(root, `case-${++cases}`);
  const repository = await createRepository(folder, { "README.md": "A shop.\n" });
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
  workspaces = new GitWorkspaces(join(folder, "workspaces"));
  const { path } = await workspaces.prepare(project, stream);
  writeFileSync(join(path, "model.txt"), "a book\n");
  candidate = (await workspaces.candidate(project, stream, EffectIdSchema.parse("round-1"))).commit;
});

describe("the files of a stream that passed the remote checks, in the repository of boros", () => {
  it("are kept as the commit that was judged, under a name beside the other ones of its branch", async () => {
    await workspaces.keepFilesPassedByRemoteChecks(project, stream, candidate);
    expect(await commitAt(project.repository, PASSED)).toBe(candidate);
  });

  it("are known to the boros that takes the place of one that died", async () => {
    await workspaces.keepFilesPassedByRemoteChecks(project, stream, candidate);
    const next = new GitWorkspaces(join(folder, "workspaces"));
    expect(await next.hasFilesPassedByRemoteChecks(project, stream, candidate)).toBe(true);
  });

  it("fail the question and the keeping for a commit that the repository does not hold", async () => {
    const unknown = CommitIdSchema.parse("f".repeat(40));
    await expect(workspaces.hasFilesPassedByRemoteChecks(project, stream, unknown)).rejects.toThrow(unknown);
    await expect(workspaces.keepFilesPassedByRemoteChecks(project, stream, unknown)).rejects.toThrow(unknown);
    expect(await workspaces.hasFilesPassedByRemoteChecks(project, stream, candidate)).toBe(false);
  });
});

import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { type CommitId, CommitIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GitWorkspaces } from "../../git-workspaces.ts";
import { gitOutput } from "../../shared/git.ts";
import { expectOrderFailsWhenCut, whileGitFailsAt } from "../../testing/cut-git.ts";
import { commitAt, createRemote, createRepository, pushedElsewhere } from "../../testing/index.ts";

vi.mock("node:child_process", async (actual) => ({
  ...(await actual<object>()),
  execFile: (await import("../../testing/played-git.ts")).execFile,
}));

const root = mkdtempSync(join(tmpdir(), "boros-git-steps-of-lines-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const stream = StreamIdSchema.parse("stream-1");
const SHELVES = "one\ntwo\nthree\nfour\nfive\nsix\nseven\n";

let cases = 0;
let folder: string;
let remote: string;
let project: ProjectConfig;
let workspaces: GitWorkspaces;

beforeEach(async () => {
  folder = join(root, `case-${++cases}`);
  const repository = await createRepository(folder, { "shelves.txt": SHELVES });
  remote = await createRemote(folder, repository);
  const origin = { id: "shop", organization: "acme", repository, remote: { url: remote } };
  project = ProjectConfigSchema.parse(origin);
  workspaces = new GitWorkspaces(join(folder, "workspaces"));
});

type Files = Readonly<Record<string, string>>;

async function sealStep(step: number, files: Files, title = `Do the step ${step}`): Promise<CommitId> {
  const { path } = await workspaces.reopen(project, stream);
  for (const [file, content] of Object.entries(files)) writeFileSync(join(path, file), content);
  return workspaces.seal(project, stream, { ask: step + 1, step, attempt: 1, title });
}

const asked = (judged: CommitId, path: string, line: number) =>
  workspaces.stepsThatWroteLines(project, stream, judged, [{ path, line }]);

describe("the steps that wrote the lines of a refusal, read from git", () => {
  it("are every step that changed a file which the trunk changed too, since the numbers count lines of both", async () => {
    await sealStep(0, { "shelves.txt": SHELVES.replace("six", "SIX") });
    const head = await sealStep(1, {
      "shelves.txt": SHELVES.replace("six", "SIX").replace("seven", "SEVEN"),
    });
    expect(await asked(head, "shelves.txt", 7)).toEqual([1]);
    await pushedElsewhere(folder, remote, "shelves.txt", `zero\n${SHELVES}`);
    const onTrunk = await workspaces.onTrunk(project, stream, head);

    expect(onTrunk).not.toBe(head);
    expect(await asked(onTrunk, "shelves.txt", 7)).toEqual([0, 1]);
  });

  it("are found when the title of a step reads like what git prints of a line", async () => {
    await sealStep(0, { "model.txt": "a book\n" });
    const head = await sealStep(1, { "model.txt": "a book\na page\n" }, "take 1 2 books");

    expect(await asked(head, "model.txt", 1)).toEqual([0]);
    expect(await asked(head, "model.txt", 2)).toEqual([1]);
  });

  it("are none of a stream whose name starts the same, and none for a commit that no step was sealed with", async () => {
    await sealStep(0, { "model.txt": "a book\n" });
    const { path } = await workspaces.reopen(project, stream);
    writeFileSync(join(path, "model.txt"), "a book\na page\n");
    await gitOutput(path, [
      "commit",
      "--quiet",
      "--all",
      "-m",
      "Own work\n\nBoros-Run: stream-10 step 4 attempt 1",
    ]);
    const head = CommitIdSchema.parse(await commitAt(project.repository, "refs/heads/boros/stream-1"));

    expect(await asked(head, "model.txt", 1)).toEqual([0]);
    expect(await asked(head, "model.txt", 2)).toEqual([0]);
  });

  it("are found in a file whose name reads like an order to git", async () => {
    await sealStep(0, { "--reverse": "a book\n" });
    const head = await sealStep(1, { "--reverse": "a book\na page\n" });

    expect(await asked(head, "--reverse", 1)).toEqual([0]);
    expect(await asked(head, "--reverse", 2)).toEqual([1]);
  });

  it("are read with no program that the repository names for reading its files", async () => {
    const { repository } = project;
    const ran = join(folder, "ran");
    await gitOutput(repository, ["config", "diff.loud.textconv", `touch '${ran}'; cat`]);
    writeFileSync(join(repository, "info", "attributes"), "*.txt diff=loud\n");
    await sealStep(0, { "model.txt": "a book\n" });
    const head = await sealStep(1, { "model.txt": "a book\na page\n" });

    expect(await asked(head, "model.txt", 1)).toEqual([0]);
    expect(await asked(head, "model.txt", 2)).toEqual([1]);
    expect(existsSync(ran)).toBe(false);
  });

  it("are not every step that changed the file when the limit of git cut the answer", async () => {
    const start = await commitAt(project.repository, "refs/heads/main");
    await sealStep(0, { "model.txt": "a book\n" });
    const head = await sealStep(1, { "model.txt": "a book\na page\n" });
    const words = `blame --incremental --no-textconv ${start}..${head} -- model.txt`;
    const ask = () => asked(head, "model.txt", 2);

    await expectOrderFailsWhenCut(project.repository, { words, folder: project.repository }, ask);
    expect(await whileGitFailsAt(words, ask)).toEqual([0, 1]);
    expect(await ask()).toEqual([1]);
  });

  it("are not told of a commit that the repository does not hold", async () => {
    await sealStep(0, { "model.txt": "a book\n" });
    const unknown = CommitIdSchema.parse("f".repeat(40));
    await expect(asked(unknown, "model.txt", 1)).rejects.toThrow(unknown);
  });
});

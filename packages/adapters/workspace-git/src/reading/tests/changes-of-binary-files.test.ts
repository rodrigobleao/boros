import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { type Change, StreamIdSchema } from "@boros/kernel";
import { assess, RiskSchema } from "@boros/kernel/testing";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { GitWorkspaces } from "../../git-workspaces.ts";
import { gitOutput } from "../../shared/git.ts";
import { createRepository, watchingGit } from "../../testing/index.ts";

const root = mkdtempSync(join(tmpdir(), "boros-git-binary-files-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const stream = StreamIdSchema.parse("stream-1");
const label = { ask: 1, step: 0, attempt: 1, title: "Change the stock" };
const risk = RiskSchema.parse({});

let cases = 0;
let folder: string;
let project: ProjectConfig;
let workspaces: GitWorkspaces;

beforeEach(async () => {
  folder = join(root, `case-${++cases}`);
  const repository = await createRepository(folder, {
    "prices.txt": "10\n",
    "stock.bin": "pens\0\npaper\nink\n",
  });
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
  workspaces = new GitWorkspaces(join(folder, "workspaces"));
});

async function sealFiles(files: Readonly<Record<string, string | undefined>>) {
  const { path } = await workspaces.prepare(project, stream);
  for (const [file, content] of Object.entries(files)) {
    if (content === undefined) rmSync(join(path, file));
    else writeFileSync(join(path, file), content);
  }
  return workspaces.seal(project, stream, label);
}

async function changeOfFiles(files: Readonly<Record<string, string | undefined>>): Promise<Change> {
  return workspaces.changes(project, stream, await sealFiles(files));
}

function keepGitFromCountingBinFiles(): void {
  writeFileSync(join(project.repository, "info", "attributes"), "*.bin -diff\n");
}

describe("what a stream changed in a file that git takes for binary", () => {
  it("counts every line of a large new file with one NUL byte, and the change is a large one", async () => {
    const change = await changeOfFiles({ "table.ts": `\0${"a line\n".repeat(5_000)}` });
    expect(change).toStrictEqual({ paths: ["table.ts"], lines: 5_000, tookFrom: [] });
    expect(assess(change, risk)).toEqual({
      tier: "T2",
      because: "It changes 5000 lines, more than 400.",
    });
  });

  it("counts the lines added and removed of a changed one, which lost some", async () => {
    expect(await changeOfFiles({ "stock.bin": "pens\0\ncards\nink\nglue\n" })).toStrictEqual({
      paths: ["stock.bin"],
      lines: 3,
      tookFrom: ["stock.bin"],
    });
  });

  it("counts all the lines of a removed one, which lost them", async () => {
    expect(await changeOfFiles({ "stock.bin": undefined })).toStrictEqual({
      paths: ["stock.bin"],
      lines: 3,
      tookFrom: ["stock.bin"],
    });
  });

  it("does not say that one that only grew lost anything", async () => {
    expect(await changeOfFiles({ "stock.bin": "pens\0\npaper\nink\nglue\n" })).toStrictEqual({
      paths: ["stock.bin"],
      lines: 1,
      tookFrom: [],
    });
  });

  it("counts its lines though the change and the settings of the repository say that it is binary", async () => {
    await gitOutput(project.repository, ["config", "diff.default.binary", "true"]);
    const files = { ".gitattributes": "*.bin -diff\n", "stock.bin": "pens\0\npaper\n" };
    expect(await changeOfFiles(files)).toStrictEqual({
      paths: [".gitattributes", "stock.bin"],
      lines: 2,
      tookFrom: ["stock.bin"],
    });
  });
});

describe("what a stream changed in files whose lines git does not count", () => {
  it("says how many they are, beside the lines of the others, and that those there before lost something", async () => {
    keepGitFromCountingBinFiles();
    const change = await changeOfFiles({
      "new.bin": "cards\n",
      "prices.txt": "10\n12\n",
      "stock.bin": "pens\0\npaper\nink\nglue\n",
    });
    expect(change).toStrictEqual({
      paths: ["new.bin", "prices.txt", "stock.bin"],
      lines: 1,
      tookFrom: ["stock.bin"],
      filesWithUncountedLines: 2,
    });
    expect(assess(change, risk)).toEqual({
      tier: "T2",
      because: "The lines of 2 of its files could not be counted, so the change is taken for a large one.",
    });
  });

  it.each([
    { what: "new", path: "new.bin", content: "cards\n", tookFrom: [] },
    { what: "changed", path: "stock.bin", content: "pens\0\n", tookFrom: ["stock.bin"] },
    { what: "removed", path: "stock.bin", content: undefined, tookFrom: ["stock.bin"] },
  ])("says so of a single one that is $what", async ({ path, content, tookFrom }) => {
    keepGitFromCountingBinFiles();
    expect(await changeOfFiles({ [path]: content })).toStrictEqual({
      paths: [path],
      lines: 0,
      tookFrom,
      filesWithUncountedLines: 1,
    });
  });

  it("is one reading of the same two commits, wherever the trunk goes between two calls of git", async () => {
    keepGitFromCountingBinFiles();
    const head = await sealFiles({ "stock.bin": "pens\0\n" });
    const takeAway = watchingGit(join(folder, "watching"), {
      after: `"$REAL_GIT" update-ref refs/heads/main ${head}`,
    });
    try {
      expect(await workspaces.changes(project, stream, head)).toStrictEqual({
        paths: ["stock.bin"],
        lines: 0,
        tookFrom: ["stock.bin"],
        filesWithUncountedLines: 1,
      });
    } finally {
      takeAway();
    }
    expect((await workspaces.changes(project, stream, head)).paths).toEqual([]);
  });
});

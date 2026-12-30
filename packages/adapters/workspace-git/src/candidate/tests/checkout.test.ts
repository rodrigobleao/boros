import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { StreamIdSchema } from "@boros/kernel";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { GitWorkspaces } from "../../git-workspaces.ts";
import { createRepository } from "../../testing/index.ts";
import { whileShut } from "../../testing/shut-paths.ts";

const root = mkdtempSync(join(tmpdir(), "boros-checkout-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const first = StreamIdSchema.parse("stream-1");
const second = StreamIdSchema.parse("stream-2");
const UNSEALED = "a book that no seal took\n";

let cases = 0;
let folder: string;
let project: ProjectConfig;
let workspacesFolder: string;
let registry: string;
let path: string;
let sameBoros: GitWorkspaces;

beforeEach(async () => {
  folder = join(root, `case-${++cases}`);
  const repository = await createRepository(folder, { "README.md": "A shop.\n" });
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
  workspacesFolder = join(folder, "workspaces");
  registry = join(repository, "worktrees");
  sameBoros = new GitWorkspaces(workspacesFolder);
  path = (await sameBoros.prepare(project, first)).path;
  writeFileSync(join(path, "model.txt"), UNSEALED);
});

function sameBorosAndNext(): GitWorkspaces[] {
  return [sameBoros, new GitWorkspaces(workspacesFolder)];
}

async function expectReopenToFindUnsealedWork(): Promise<void> {
  for (const boros of sameBorosAndNext()) {
    expect(await boros.reopen(project, first)).toEqual({ stream: first, path });
    expect(readFileSync(join(path, "model.txt"), "utf8")).toBe(UNSEALED);
  }
}

describe("a stream with unsealed work whose workspace cannot be looked up", () => {
  it.each([
    ["the registry", "scandir", () => [registry, registry]],
    [
      "the link of its registration",
      "open",
      () => [join(registry, first, "gitdir"), join(registry, first, "gitdir")],
    ],
    ["the path of its folder", "realpath", () => [workspacesFolder, path]],
  ])("fails the order when %s cannot be read, and keeps the work", async (_name, syscall, places) => {
    const [shut = "", unread = ""] = places();
    await whileShut(shut, async () => {
      for (const boros of sameBorosAndNext()) {
        const failure = { code: "EACCES", syscall, path: unread };
        await expect(boros.reopen(project, first)).rejects.toMatchObject(failure);
      }
    });
    await expectReopenToFindUnsealedWork();
  });

  it("fails the order when a file stands in the place of the registry, and keeps the work", async () => {
    const aside = join(folder, "registry-aside");
    renameSync(registry, aside);
    writeFileSync(registry, "");
    for (const boros of sameBorosAndNext()) {
      const failure = { code: "ENOTDIR", syscall: "scandir", path: registry };
      await expect(boros.reopen(project, first)).rejects.toMatchObject(failure);
    }
    rmSync(registry);
    renameSync(aside, registry);
    await expectReopenToFindUnsealedWork();
  });
});

describe("a workspace that is not there", () => {
  const MISSING = "The workspace of the stream stream-2 is missing.";

  it("is told as missing when the folder over it became a file", async () => {
    const file = join(folder, "became-a-file");
    writeFileSync(file, "");
    const boros = new GitWorkspaces(join(file, "workspaces"));
    await expect(boros.locate(project, second)).rejects.toThrow(MISSING);
  });

  it("is told as missing when the repository has no registry, whatever stands at its path", async () => {
    mkdirSync(join(workspacesFolder, second));
    rmSync(registry, { recursive: true });
    await expect(sameBoros.locate(project, second)).rejects.toThrow(MISSING);
  });

  it("is told as missing, and another is found, beside a stray file and a workspace whose folder became a file", async () => {
    mkdirSync(join(workspacesFolder, second));
    writeFileSync(join(registry, "stray"), "");
    const file = join(folder, "became-a-file");
    writeFileSync(file, "");
    mkdirSync(join(registry, "stream-9"));
    writeFileSync(join(registry, "stream-9", "gitdir"), `${join(file, "stream-9", ".git")}\n`);

    await expect(sameBoros.locate(project, second)).rejects.toThrow(MISSING);
    await expectReopenToFindUnsealedWork();
  });
});

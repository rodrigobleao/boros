import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { CommitIdSchema, EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { PATHS_OF_PATCHES } from "@boros/kernel/testing";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { GitWorkspaces } from "../git-workspaces.ts";
import { createRepository, watchingGit } from "../testing/index.ts";

const root = mkdtempSync(join(tmpdir(), "boros-git-added-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const stream = StreamIdSchema.parse("stream-1");
const round = EffectIdSchema.parse("round-1");
const TEMPORARY_VARIABLE = "TMPDIR";
const temporaryOfTheMachine = process.env[TEMPORARY_VARIABLE];

let cases = 0;
let project: ProjectConfig;
let workspaces: GitWorkspaces;
let temporary: string;
let unwatch = () => {};

beforeEach(async () => {
  const folder = join(root, `case-${++cases}`);
  const repository = await createRepository(folder, { "README.md": "A shop.\n", "prices.txt": "10\n" });
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
  workspaces = new GitWorkspaces(join(folder, "workspaces"));
  temporary = join(folder, "temporary");
  mkdirSync(temporary);
  process.env[TEMPORARY_VARIABLE] = temporary;
});
afterEach(() => {
  unwatch();
  unwatch = () => {};
  if (temporaryOfTheMachine === undefined) delete process.env[TEMPORARY_VARIABLE];
  else process.env[TEMPORARY_VARIABLE] = temporaryOfTheMachine;
});

describe("the lines that a candidate adds, read by git", () => {
  it("are read from a patch of their own, which leaves nothing in the temporary folder and leaves the file of the gates as it was", async () => {
    const { path } = await workspaces.prepare(project, stream);
    writeFileSync(join(path, "prices.txt"), "10\n20\n10\n");
    const { commit, patch } = await workspaces.candidate(project, stream, round);
    const told = readFileSync(patch, "utf8");

    expect(await workspaces.added(project, stream, commit)).toEqual([
      { file: { kind: "named", path: "prices.txt" }, line: 2, text: "20" },
      { file: { kind: "named", path: "prices.txt" }, line: 3, text: "10" },
    ]);
    expect(tmpdir()).toBe(temporary);
    expect(readdirSync(temporary)).toEqual([]);
    expect(readFileSync(patch, "utf8")).toBe(told);
    expect(readdirSync(dirname(patch))).toEqual(["stream-1.patch"]);
  });

  it("go through a file in a folder made for them alone, in the temporary folder of the machine", async () => {
    const { path } = await workspaces.prepare(project, stream);
    writeFileSync(join(path, "prices.txt"), "12\n");
    const { commit } = await workspaces.candidate(project, stream, round);
    const asked = join(root, `asked-${cases}.txt`);
    unwatch = watchingGit(join(root, `watching-${cases}`), { before: `printf '%s\\n' "$@" >> '${asked}'` });
    await workspaces.added(project, stream, commit);

    const written = readFileSync(asked, "utf8")
      .split("\n")
      .filter((argument) => argument.startsWith("--output="));
    expect(written.map((argument) => argument.replace(temporary, "TEMPORARY"))).toEqual([
      expect.stringMatching(/^--output=TEMPORARY\/boros-added-[A-Za-z0-9]{6}\/candidate\.patch\.draft$/),
    ]);
  });

  it("are under the path that each file has on the disk, whatever git has to write around it", async () => {
    const { path } = await workspaces.prepare(project, stream);
    for (const name of PATHS_OF_PATCHES) {
      mkdirSync(dirname(join(path, name)), { recursive: true });
      writeFileSync(join(path, name), "one\n");
    }
    const { commit } = await workspaces.candidate(project, stream, round);
    const added = await workspaces.added(project, stream, commit);

    expect(new Set(added.map((line) => line.file))).toEqual(
      new Set(PATHS_OF_PATCHES.map((name) => ({ kind: "named", path: name }))),
    );
    expect(added).toHaveLength(PATHS_OF_PATCHES.length);
  });

  it("fail with what git said for a commit that the repository does not hold, and leave nothing in the temporary folder", async () => {
    await workspaces.prepare(project, stream);
    const unknown = CommitIdSchema.parse("f".repeat(40));

    await expect(workspaces.added(project, stream, unknown)).rejects.toThrow(/^git merge-base f{40} /);
    expect(readdirSync(temporary)).toEqual([]);
  });
});

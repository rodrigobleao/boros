import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { type CommitId, StreamIdSchema } from "@boros/kernel";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gitOutput } from "./git.ts";
import { GitWorkspaces } from "./git-workspaces.ts";
import { createRepository, watchingGit } from "./testing/index.ts";

const root = mkdtempSync(join(tmpdir(), "boros-brought-test-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const stream = StreamIdSchema.parse("stream-1");

let cases = 0;
let folder: string;
let temporary: string;
let project: ProjectConfig;
let workspaces: GitWorkspaces;
let unwatch = () => {};

beforeEach(async () => {
  folder = join(root, `case-${++cases}`);
  const repository = await createRepository(folder, { "façade.txt": "10\nlast\n\n" });
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
  workspaces = new GitWorkspaces(join(folder, "workspaces"));
  temporary = join(folder, "temporary");
  mkdirSync(temporary);
  vi.stubEnv("TMPDIR", temporary);
});
afterEach(() => {
  unwatch();
  unwatch = () => {};
  vi.unstubAllEnvs();
});

async function enterTrunkWithNewPrice(): Promise<CommitId> {
  const { path } = await workspaces.prepare(project, stream);
  writeFileSync(join(path, "façade.txt"), "12\nlast\n\n");
  const merged = await workspaces.seal(project, stream, { ask: 1, step: 0, attempt: 1, title: "Raise" });
  expect(await workspaces.integrate(project, stream, merged)).toEqual({ kind: "merged", commit: merged });
  return merged;
}

describe("the patch of what a stream brought into the trunk, read by git", () => {
  it("is whole to its last line, with paths as they are, and leaves no name and no file behind", async () => {
    const merged = await enterTrunkWithNewPrice();
    const names = () => gitOutput(project.repository, ["for-each-ref"]);
    const before = await names();
    const patch = await workspaces.patchBroughtIntoTrunk(project, stream, merged);

    expect(patch.replace(/^index .*\n/m, "")).toBe(
      [
        "diff --git a/façade.txt b/façade.txt",
        "--- a/façade.txt",
        "+++ b/façade.txt",
        "@@ -1,3 +1,3 @@",
        "-10",
        "+12",
        " last",
        " ",
        "",
      ].join("\n"),
    );
    expect(await names()).toBe(before);
    expect(readdirSync(temporary)).toEqual([]);
  });

  it("goes through a file in a folder made for it alone, in the temporary folder of the machine", async () => {
    const merged = await enterTrunkWithNewPrice();
    const asked = join(folder, "asked.txt");
    unwatch = watchingGit(join(folder, "watching"), { before: `printf '%s\\n' "$@" >> '${asked}'` });
    await workspaces.patchBroughtIntoTrunk(project, stream, merged);

    const written = readFileSync(asked, "utf8")
      .split("\n")
      .filter((argument) => argument.startsWith("--output="));
    expect(written.map((argument) => argument.replace(temporary, "TEMPORARY"))).toEqual([
      expect.stringMatching(/^--output=TEMPORARY\/boros-brought-[A-Za-z0-9]{6}\/candidate\.patch$/),
    ]);
  });

  it("is the same text when the repository would shorten names to another length", async () => {
    const merged = await enterTrunkWithNewPrice();
    const patch = await workspaces.patchBroughtIntoTrunk(project, stream, merged);
    await gitOutput(project.repository, ["config", "core.abbrev", "20"]);

    expect(await workspaces.patchBroughtIntoTrunk(project, stream, merged)).toBe(patch);
  });

  it("is the same text whatever the repository is set to do with a comparison", async () => {
    const { path } = await workspaces.prepare(project, stream);
    renameSync(join(path, "façade.txt"), join(path, "façades.txt"));
    const merged = await workspaces.seal(project, stream, { ask: 1, step: 0, attempt: 1, title: "Move" });
    await workspaces.integrate(project, stream, merged);
    const patch = await workspaces.patchBroughtIntoTrunk(project, stream, merged);
    expect(patch).toContain("\nrename from façade.txt\nrename to façades.txt\n");

    for (const [name, value] of [
      ["color.diff", "always"],
      ["diff.renames", "false"],
      ["core.quotepath", "true"],
    ] as const) {
      await gitOutput(project.repository, ["config", name, value]);
    }
    expect(await workspaces.patchBroughtIntoTrunk(project, stream, merged)).toBe(patch);
  });

  it("holds every line of a file that git takes for no text", async () => {
    const { path } = await workspaces.prepare(project, stream);
    writeFileSync(join(path, "note.txt"), "a byte that no text holds: \0\n");
    const merged = await workspaces.seal(project, stream, { ask: 1, step: 0, attempt: 1, title: "Note" });
    await workspaces.integrate(project, stream, merged);

    expect(await workspaces.patchBroughtIntoTrunk(project, stream, merged)).toContain(
      "\n+a byte that no text holds: \0\n",
    );
  });

  it("starts after a commit of the trunk whose message only quotes the mark of the stream inside a line", async () => {
    const { repository } = project;
    writeFileSync(join(folder, "other.txt"), "other work\n");
    const blob = await gitOutput(repository, ["hash-object", "-w", join(folder, "other.txt")]);
    const index = { GIT_INDEX_FILE: join(folder, "other.index") };
    await gitOutput(repository, ["read-tree", "main"], undefined, index);
    const entry = `100644,${blob},other.txt`;
    await gitOutput(repository, ["update-index", "--add", "--cacheinfo", entry], undefined, index);
    const tree = await gitOutput(repository, ["write-tree"], undefined, index);
    const message = "Before the commit that says Boros-Run: stream-1 step 0 attempt 1 ask 1";
    const quoting = await gitOutput(repository, ["commit-tree", tree, "-p", "main", "-m", message]);
    await gitOutput(repository, ["update-ref", "refs/heads/main", quoting]);
    const patch = await workspaces.patchBroughtIntoTrunk(project, stream, await enterTrunkWithNewPrice());

    expect(patch).toContain("\n+12\n");
    expect(patch).not.toContain("other.txt");
  });
});

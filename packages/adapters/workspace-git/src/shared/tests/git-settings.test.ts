import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { gitOutput as gitOutputForOtherPackages } from "../../index.ts";
import { writePatch } from "../../reading/patch.ts";
import { commitAt, createRepository } from "../../testing/index.ts";
import { git, gitOutput } from "../git.ts";

const root = mkdtempSync(join(tmpdir(), "boros-git-settings-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let cases = 0;
let folder: string;
let repository: string;
let marker: string;
let program: string;

beforeEach(async () => {
  folder = join(root, `case-${++cases}`);
  repository = await createRepository(folder, { "prices.txt": "10\n" });
  marker = join(folder, "ran");
  program = join(folder, "program.sh");
  writeFileSync(program, `#!/bin/sh\necho ran >> '${marker}'\n`, { mode: 0o755 });
});

async function commitOnMain(entry: string): Promise<string> {
  const seed = join(folder, "seed");
  await gitOutput(seed, ["update-index", "--add", "--cacheinfo", entry]);
  await gitOutput(seed, ["commit", "--quiet", "--message", `Hold ${entry}`]);
  return commitAt(seed, "HEAD");
}

describe("a git that reaches no remote", () => {
  it("is refused a folder", async () => {
    const listed = await git(folder, ["ls-remote", repository]);
    expect(listed).toMatchObject({ ok: false, output: expect.stringMatching(/^fatal: .*'file'/) });
  });
});

describe("the git that other packages are given", () => {
  it("clones a bundle, which is a file of this machine", async () => {
    const bundle = join(folder, "shop.bundle");
    const cloned = join(folder, "cloned.git");
    await gitOutputForOtherPackages(repository, ["bundle", "create", bundle, "--all"]);
    await gitOutputForOtherPackages(folder, ["clone", "--quiet", "--bare", bundle, cloned]);
    expect(await commitAt(cloned, "main")).toBe(await commitAt(repository, "main"));
  });

  it("is refused another protocol, also in a repository that allows it", async () => {
    await gitOutput(repository, ["config", "protocol.ext.allow", "always"]);
    const listing = ["ls-remote", `ext::${program}`];
    expect((await git(repository, listing)).ok).toBe(false);
    expect(existsSync(marker)).toBe(true);
    rmSync(marker);

    await expect(gitOutputForOtherPackages(repository, listing)).rejects.toThrow(/: fatal: .*'ext'/);
    expect(existsSync(marker)).toBe(false);
  });
});

describe("a comparison in a repository that has settings of its own for it", () => {
  it("runs no program that the repository names to compare files, when the call does not say so itself", async () => {
    const before = await commitAt(repository, "main");
    const seed = join(folder, "seed");
    writeFileSync(join(seed, "prices.txt"), "12\n");
    await gitOutput(seed, ["commit", "--quiet", "--all", "--message", "Raise the price"]);
    await gitOutput(seed, ["config", "diff.external", program]);

    const comparing = ["diff", before, "HEAD"];
    const withFolderForCopies = { TMPDIR: folder };
    await git(seed, ["-c", `diff.external=${program}`, ...comparing], undefined, withFolderForCopies);
    expect(existsSync(marker)).toBe(true);
    rmSync(marker);

    await git(seed, comparing, undefined, withFolderForCopies);
    expect(existsSync(marker)).toBe(false);
    expect(await gitOutput(seed, ["diff", "--no-ext-diff", before, "HEAD"])).toContain("-10\n+12");
  });

  it("shows a link to another repository by its two commits, when the repository asks for the list of what they hold", async () => {
    const [was, is] = ["1".repeat(40), "2".repeat(40)];
    const linked = await commitOnMain(`160000,${was},library`);
    const moved = await commitOnMain(`160000,${is},library`);
    const seed = join(folder, "seed");
    await gitOutput(seed, ["config", "diff.submodule", "log"]);
    const patch = join(folder, "patches", "change.patch");

    await writePatch({ gitDir: join(seed, ".git"), workTree: seed }, moved, linked, patch);
    const lines = readFileSync(patch, "utf8").split("\n");
    expect(lines).toContain(`-Subproject commit ${was}`);
    expect(lines).toContain(`+Subproject commit ${is}`);
  });
});

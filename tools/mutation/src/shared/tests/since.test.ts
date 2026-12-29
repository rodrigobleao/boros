import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { changedLines } from "../patch.ts";
import { commitOfProjectFolder, patchSince } from "../since.ts";

const root = mkdtempSync(join(tmpdir(), "boros-since-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** A folder outside the repository, of this run alone: what a program leaves there is gone with it. */
const outside = mkdtempSync(join(tmpdir(), "boros-since-outside-"));
afterAll(() => rmSync(outside, { recursive: true, force: true }));

/** Runs git in the folder with no settings of the machine, and answers what it printed. */
function git(...args: string[]): string {
  const env = {
    PATH: process.env["PATH"] ?? "",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "test",
    GIT_AUTHOR_EMAIL: "test@localhost",
    GIT_COMMITTER_NAME: "test",
    GIT_COMMITTER_EMAIL: "test@localhost",
  };
  return execFileSync("git", args, { cwd: root, env, encoding: "utf8" });
}

git("init", "--quiet", "--initial-branch=main");
writeFileSync(join(root, "kept.ts"), "one\ntwo\nthree\n");
writeFileSync(join(root, "moved.ts"), Array.from({ length: 12 }, (_, line) => `line ${line}\n`).join(""));
git("add", "--all");
git("commit", "--quiet", "--message", "start");
const start = git("rev-parse", "HEAD").trim();
writeFileSync(join(root, "kept.ts"), "one\nTWO\nthree\n");
git("add", "--all");
git("commit", "--quiet", "--message", "a commit of the change");
writeFileSync(join(root, "kept.ts"), "one\nTWO\nthree\nfour\n");
writeFileSync(join(root, "new.ts"), "never added to git\n");
git("mv", "moved.ts", "renamed.ts");

/** What a patch changes, as plain values. */
function read(patch: string): Record<string, number[]> {
  return Object.fromEntries([...changedLines(patch)].map(([file, lines]) => [file, [...lines].sort()]));
}

describe("the change of a folder since it left a commit", () => {
  it("is what its commits changed and what is not committed yet, with the files that git was never told of", () => {
    expect(read(patchSince(root, start))).toEqual({ "kept.ts": [2, 4], "new.ts": [1] });
  });

  it("says that a file moved, so that its lines are not taken for new ones", () => {
    const patch = patchSince(root, start);
    expect(patch).toContain("rename from moved.ts\nrename to renamed.ts\n");
    expect(read(patch)).not.toHaveProperty("renamed.ts");
  });

  it("is only what is not committed, since the commit that the folder is on", () => {
    expect(read(patchSince(root, "HEAD"))).toEqual({ "kept.ts": [4], "new.ts": [1] });
  });

  it("leaves the folder as it was: what git would commit, and no file of its own", () => {
    const status = git("status", "--porcelain");
    const files = readdirSync(root).sort();
    patchSince(root, start);
    expect(git("status", "--porcelain")).toBe(status);
    expect(status).toContain("?? new.ts");
    expect(readdirSync(root).sort()).toEqual(files);
  });

  it("writes nothing to the repository, which a run of boros may only read", () => {
    const unknown = join(root, "unknown.ts");
    writeFileSync(unknown, "no object of git holds this yet\n");
    const objectFiles = () => readdirSync(join(root, ".git", "objects"), { recursive: true }).sort();
    const before = objectFiles();
    try {
      expect(read(patchSince(root, "HEAD"))).toMatchObject({ "unknown.ts": [1] });
      expect(objectFiles()).toEqual(before);
    } finally {
      rmSync(unknown);
    }
  });

  it("asks git with the settings that the environment gives it, as the sandbox of a run does", () => {
    const ignored = join(outside, "ignored-by-the-environment");
    writeFileSync(ignored, "new.ts\n");
    vi.stubEnv("GIT_CONFIG_COUNT", "1");
    vi.stubEnv("GIT_CONFIG_KEY_0", "core.excludesFile");
    vi.stubEnv("GIT_CONFIG_VALUE_0", ignored);
    try {
      expect(read(patchSince(root, "HEAD"))).toEqual({ "kept.ts": [4] });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("is the same whatever the person who runs it has set git to do with a comparison", () => {
    const plain = patchSince(root, start);
    const marker = join(outside, "since-ran-a-program");
    const program = `sh -c 'echo ran > ${marker}; echo CONVERTED'`;
    writeFileSync(join(root, ".git", "info", "attributes"), "*.ts diff=reader\n");
    for (const [name, value] of [
      ["color.diff", "always"],
      ["diff.renames", "false"],
      ["diff.external", program],
      ["diff.reader.textconv", program],
    ]) {
      git("config", name ?? "", value ?? "");
    }
    try {
      expect(patchSince(root, start)).toBe(plain);
      expect(existsSync(marker)).toBe(false);
    } finally {
      for (const name of ["color.diff", "diff.renames", "diff.external", "diff.reader.textconv"]) {
        git("config", "--unset", name);
      }
      rmSync(join(root, ".git", "info", "attributes"));
    }
  });

  it("holds every line of a file that the folder tells git not to compare, or that git takes for no text", () => {
    const written = [".gitattributes", "hidden.ts", "odd.ts"].map((name) => join(root, name));
    writeFileSync(join(root, ".gitattributes"), "hidden.ts -diff\n");
    writeFileSync(join(root, "hidden.ts"), "export const one = 1;\nexport const two = 2;\n");
    writeFileSync(join(root, "odd.ts"), "export const odd = '\0';\n");
    try {
      expect(read(patchSince(root, "HEAD"))).toMatchObject({ "hidden.ts": [1, 2], "odd.ts": [1] });
    } finally {
      for (const file of written) rmSync(file);
    }
  });

  it("takes a change of more than a megabyte", () => {
    const large = join(root, "large.ts");
    writeFileSync(large, `${"export const filler = 1;\n".repeat(60_000)}`);
    try {
      const patch = patchSince(root, "HEAD");
      expect(patch.length).toBeGreaterThan(1_500_000);
      expect(changedLines(patch).get("large.ts")?.size).toBe(60_000);
    } finally {
      rmSync(large);
    }
  });

  it("names the files from the folder, and none outside it, for a project that is a folder of a repository", () => {
    mkdirSync(join(root, "inside"));
    writeFileSync(join(root, "inside", "deep.ts"), "inside the folder\n");
    try {
      expect(read(patchSince(join(root, "inside"), "HEAD"))).toEqual({ "deep.ts": [1] });
    } finally {
      rmSync(join(root, "inside"), { recursive: true });
    }
  });

  it("fails, saying what git said, for a commit that is not there", () => {
    expect(() => patchSince(root, "no-such-commit")).toThrow("no-such-commit");
  });
});

describe("the commit of a project", () => {
  it("is the one that its folder is at, whatever the folder holds that is not committed", () => {
    const newest = readFileSync(join(root, ".git", "refs", "heads", "main"), "utf8").trim();
    expect(newest).not.toBe(start);
    expect(commitOfProjectFolder(root)).toBe(newest);
  });

  it("is none outside a repository and in one with no commit yet, and what git complains of is not shown", () => {
    const empty = mkdtempSync(join(outside, "empty-"));
    execFileSync("git", ["init", "--quiet"], { cwd: empty });
    const shown = vi.spyOn(process.stderr, "write");
    for (const folder of [outside, empty])
      expect(() => commitOfProjectFolder(folder)).toThrow("Command failed: git rev-parse HEAD\n");
    expect(shown).not.toHaveBeenCalled();
    shown.mockRestore();
  });
});

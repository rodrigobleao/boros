import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../test/temp";
import { Git, unsafePush } from "./git";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });

/** A clone with one commit pushed to its bare remote on `main`. */
function repo(): { code: string; remote: string } {
  const root = tempDir("git");
  const remote = join(root, "origin.git");
  const code = join(root, "code");
  git(root, "init", "-q", "--bare", "-b", "main", remote);
  git(root, "init", "-q", "-b", "main", code);
  git(code, "remote", "add", "origin", remote);
  git(code, "commit", "-q", "--allow-empty", "-m", "init");
  git(code, "push", "-q", "origin", "main");
  return { code, remote };
}

describe("pushing", () => {
  it.each([["--force"], ["-f"], ["-uf"], ["--mirror"], ["--delete"]])("refuses `push %s`", async (flag) => {
    const r = repo();
    const before = git(r.remote, "rev-parse", "main");
    await expect(new Git(r.code).run("push", flag, "origin", "main")).rejects.toThrow(
      "use --force-with-lease",
    );
    expect((await new Git(r.code).tryRun("push", flag, "origin", "main")).ok).toBe(false);
    expect(git(r.remote, "rev-parse", "main")).toBe(before);
  });

  it("refuses a forced or deleting refspec", () => {
    expect(unsafePush(["push", "origin", "+main"])).toContain("+main");
    expect(unsafePush(["push", "origin", "+HEAD:main"])).toContain("+HEAD:main");
    expect(unsafePush(["push", "origin", ":main"])).toContain(":main");
  });

  it("allows a push with a lease and a plain push", () => {
    expect(unsafePush(["push", "--force-with-lease", "-u", "origin", "feat/X-1-a"])).toBeNull();
    expect(unsafePush(["push", "-u", "origin", "HEAD:main"])).toBeNull();
    expect(unsafePush(["fetch", "--force", "origin"])).toBeNull();
  });

  it("never overwrites a branch that moved on the remote since the last fetch", async () => {
    const r = repo();
    const other = join(r.remote, "..", "other");
    git(join(r.remote, ".."), "clone", "-q", r.remote, other);
    git(other, "commit", "-q", "--allow-empty", "-m", "someone else");
    git(other, "push", "-q", "origin", "main");
    const theirs = git(r.remote, "rev-parse", "main");
    git(r.code, "commit", "-q", "--amend", "--allow-empty", "-m", "rewritten");
    await expect(new Git(r.code).push("main", { rewritten: true })).rejects.toThrow();
    expect(git(r.remote, "rev-parse", "main")).toBe(theirs);
  });
});

/** Every TypeScript source of the heart, tests excluded. */
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return sources(path);
    return e.name.endsWith(".ts") && !e.name.endsWith(".test.ts") ? [path] : [];
  });
}

describe("the heart's code", () => {
  it("never force-pushes without a lease", () => {
    const root = join(import.meta.dirname, "..");
    const offenders = sources(join(root, "src")).flatMap((file) =>
      readFileSync(file, "utf8")
        .split("\n")
        .map((line, i) => ({ line, at: `${relative(root, file)}:${i + 1}` }))
        .filter(
          ({ line }) =>
            /["'`]push["'`]|git push/.test(line) &&
            /["'`\s](--force|-f)(?!-with-lease)["'`\s]|["'`]\+/.test(line),
        )
        .map(({ at }) => at),
    );
    expect(offenders).toEqual([]);
  });
});

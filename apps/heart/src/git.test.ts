import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../test/temp";
import { Git, unsafePush } from "./git";
import { cardStart } from "./pipeline/recovery";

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

describe("a new run of a card whose branch was already pushed", () => {
  const BRANCH = "feat/APP-1-card";

  /** A card's earlier work, pushed to the remote, and a default branch that moved on since. */
  function pushed() {
    const r = repo();
    git(r.code, "config", "user.name", "t");
    git(r.code, "config", "user.email", "t@t");
    git(r.code, "checkout", "-q", "-b", BRANCH);
    git(r.code, "commit", "-q", "--allow-empty", "-m", "earlier work");
    git(r.code, "push", "-q", "origin", BRANCH);
    git(r.code, "checkout", "-q", "main");
    git(r.code, "commit", "-q", "--allow-empty", "-m", "another card");
    git(r.code, "push", "-q", "origin", "main");
    const earlier = git(r.remote, "rev-parse", BRANCH).trim();
    return { ...r, earlier, worktree: join(r.code, "..", "worktree") };
  }

  it("has its push rejected when the branch is recreated from the default branch", async () => {
    const r = pushed();
    await new Git(r.code).addWorktree(r.worktree, BRANCH, "origin/main");
    git(r.worktree, "commit", "-q", "--allow-empty", "-m", "new work");

    await expect(new Git(r.worktree).push(BRANCH)).rejects.toThrow(`git push -u origin ${BRANCH}`);

    expect(git(r.remote, "rev-parse", BRANCH).trim()).toBe(r.earlier);
  });

  it("continues on the pushed branch, so its push is accepted", async () => {
    const r = pushed();
    const code = new Git(r.code);
    // The local branch is gone, as on a run that only finds the work on the remote.
    git(r.code, "branch", "-q", "-D", BRANCH);

    const start = await cardStart(code, BRANCH, { retry: false, fresh: false });
    await code.addWorktree(r.worktree, BRANCH, start.kind === "resume" ? start.ref : "origin/main");
    git(r.worktree, "commit", "-q", "--allow-empty", "-m", "new work");
    await new Git(r.worktree).push(BRANCH);

    expect(git(r.remote, "rev-parse", `${BRANCH}~1`).trim()).toBe(r.earlier);
  });
});

describe("bringing a branch up to date", () => {
  /** A `card` branch and `main` that both changed a.ts after they parted; `main` is checked out. */
  function diverged() {
    const code = tempDir("git-rebase");
    git(code, "init", "-q", "-b", "main");
    git(code, "config", "user.name", "t");
    git(code, "config", "user.email", "t@t");
    const commit = (file: string, text: string) => {
      writeFileSync(join(code, file), text);
      git(code, "add", "-A");
      git(code, "commit", "-qm", `change ${file}`);
    };
    commit("a.ts", "base\n");
    git(code, "checkout", "-q", "-b", "card");
    commit("a.ts", "card\n");
    git(code, "checkout", "-q", "main");
    commit("a.ts", "main\n");
    return { code, commit };
  }

  /** As `diverged`, with the conflict resolved by merging `main` into `card`. */
  function resolvedByMerge() {
    const r = diverged();
    git(r.code, "checkout", "-q", "card");
    expect(() => git(r.code, "merge", "-q", "main")).toThrow();
    r.commit("a.ts", "main and card\n");
    git(r.code, "checkout", "-q", "main");
    return r;
  }

  it("keeps a conflict resolved by a merge when the base moves again", async () => {
    const r = resolvedByMerge();
    r.commit("b.ts", "b\n");
    git(r.code, "checkout", "-q", "card");
    const before = git(r.code, "rev-parse", "HEAD").trim();

    expect(await new Git(r.code).rebase("main")).toBe(true);

    expect(readFileSync(join(r.code, "a.ts"), "utf8")).toBe("main and card\n");
    expect(readFileSync(join(r.code, "b.ts"), "utf8")).toBe("b\n");
    expect(() => git(r.code, "merge-base", "--is-ancestor", "main", "HEAD")).not.toThrow();
    expect(() => git(r.code, "merge-base", "--is-ancestor", before, "HEAD")).not.toThrow();
  });

  it("leaves a merged branch untouched when the base conflicts with it again", async () => {
    const r = resolvedByMerge();
    r.commit("a.ts", "main again\n");
    git(r.code, "checkout", "-q", "card");
    const before = git(r.code, "rev-parse", "HEAD");

    expect(await new Git(r.code).rebase("main")).toBe(false);

    expect(git(r.code, "rev-parse", "HEAD")).toBe(before);
    expect(git(r.code, "status", "--porcelain")).toBe("");
    expect(() => git(r.code, "rev-parse", "--verify", "-q", "MERGE_HEAD")).toThrow();
  });

  it("rebases a branch without merges, keeping its history linear", async () => {
    const r = diverged();
    git(r.code, "checkout", "-q", "-b", "other", "main~1");
    r.commit("c.ts", "c\n");

    expect(await new Git(r.code).rebase("main")).toBe(true);

    expect(git(r.code, "rev-list", "--merges", "main..HEAD")).toBe("");
    expect(git(r.code, "rev-parse", "HEAD~1")).toBe(git(r.code, "rev-parse", "main"));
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

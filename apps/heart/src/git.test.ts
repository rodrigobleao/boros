import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { tempDir } from "../test/temp";
import { brokenWorktree, Git, hasOrigin, setWorktreeAside, unsafePush } from "./git";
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

/** Runs `body` with a fake `git` first on PATH: `script` handles a fetch, the real git everything else. */
async function withFakeFetch(script: string, body: () => Promise<void>): Promise<void> {
  return withFakeGit("fetch", script, body);
}

/** Runs `body` with a fake `git` first on PATH: `script` handles `command`, the real git everything else. */
async function withFakeGit(command: string, script: string, body: () => Promise<void>): Promise<void> {
  const real = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  const bin = tempDir("fake-git");
  writeFileSync(
    join(bin, "git"),
    `#!/bin/sh\nif [ "$1" = ${command} ]; then\n${script}\nfi\nexec "${real}" "$@"\n`,
  );
  chmodSync(join(bin, "git"), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  try {
    await body();
  } finally {
    process.env.PATH = path;
  }
}

describe("fetching", () => {
  it("runs two fetches of one repository, started together, one after the other", async () => {
    const r = repo();
    const worktree = join(r.code, "..", "worktree");
    git(r.code, "worktree", "add", "-q", "--detach", worktree);
    const log = join(r.code, "..", "fetches");
    await withFakeFetch(`echo start >> "${log}"; sleep 0.3; echo end >> "${log}"`, async () => {
      await Promise.all([
        new Git(r.code).run("fetch", "origin"),
        new Git(worktree).tryRun("fetch", "origin"),
      ]);
    });
    expect(readFileSync(log, "utf8").split("\n")).toEqual(["start", "end", "start", "end", ""]);
  });

  it("fails with git's error once a ref stays locked", async () => {
    const r = repo();
    await withFakeFetch(`echo "error: cannot lock ref 'refs/remotes/origin/main'" >&2; exit 1`, async () => {
      await expect(new Git(r.code).run("fetch", "origin")).rejects.toThrow("cannot lock ref");
    });
  });

  it("gives up on a hung fetch, so the ones waiting behind it still run", async () => {
    const r = repo();
    const hung = join(r.code, "..", "hung");
    await withFakeFetch(`if [ ! -e "${hung}" ]; then : > "${hung}"; exec sleep 30; fi`, async () => {
      const first = new Git(r.code, { fetchTimeoutMs: 500 }).tryRun("fetch", "origin");
      const second = new Git(r.code).tryRun("fetch", "origin");
      expect(await first).toEqual({ ok: false, out: "git fetch timed out" });
      expect((await second).ok).toBe(true);
    });
  });
});

/** Whether the process `pid` still runs. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("a remote command that never ends (FIX-223)", () => {
  // The stub stands for git waiting on ssh: a child that sleeps and holds git's output open.
  const sleepingChild = (pidFile: string) => `sleep 30 & echo $! > "${pidFile}"; wait; exit 0`;

  it.each([
    ["ls-remote", ["ls-remote", "origin", "refs/heads/main"]],
    ["fetch", ["fetch", "origin"]],
    ["push", ["push", "origin", "main"]],
    ["pull", ["pull", "--ff-only"]],
    ["remote", ["remote", "update"]],
  ])("kills `git %s` and its children once its timeout expires", async (command, args) => {
    const r = repo();
    const pidFile = join(r.code, "..", "child.pid");
    await withFakeGit(command, sleepingChild(pidFile), async () => {
      const started = Date.now();
      const result = await new Git(r.code, { remoteTimeoutMs: 500 }).tryRun(...args);
      expect(result).toEqual({ ok: false, out: `git ${command} timed out` });
      expect(Date.now() - started).toBeLessThan(10_000);
    });
    const child = Number(readFileSync(pidFile, "utf8").trim());
    await vi.waitFor(() => expect(alive(child)).toBe(false), { timeout: 5_000 });
  });

  it("throws from run once its timeout expires", async () => {
    const r = repo();
    const pidFile = join(r.code, "..", "child.pid");
    await withFakeGit("ls-remote", sleepingChild(pidFile), async () => {
      await expect(new Git(r.code, { remoteTimeoutMs: 500 }).run("ls-remote", "origin")).rejects.toThrow(
        "git ls-remote timed out",
      );
    });
  });

  it("leaves a local command that takes long alone", async () => {
    const r = repo();
    await withFakeGit("status", "sleep 1; exit 0", async () => {
      expect((await new Git(r.code, { remoteTimeoutMs: 200 }).tryRun("status")).ok).toBe(true);
    });
  });

  it("gives up on a real ls-remote whose server never answers", async () => {
    const r = repo();
    const pidFile = join(r.code, "..", "pack.pid");
    const hang = join(r.code, "..", "hang.sh");
    writeFileSync(hang, `#!/bin/sh\necho $$ > "${pidFile}"\nexec sleep 30\n`);
    chmodSync(hang, 0o755);
    git(r.code, "config", "remote.origin.uploadpack", hang);
    const result = await new Git(r.code, { remoteTimeoutMs: 1_000 }).tryRun("ls-remote", "origin");
    expect(result).toEqual({ ok: false, out: "git ls-remote timed out" });
    await vi.waitFor(() => expect(existsSync(pidFile)).toBe(true));
    const server = Number(readFileSync(pidFile, "utf8").trim());
    await vi.waitFor(() => expect(alive(server)).toBe(false), { timeout: 5_000 });
  });
});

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

describe("keeping a worktree's unfinished work (FIX-137)", () => {
  const BRANCH = "card";

  /** `card` and `main` that both changed a.ts and b.ts, with a merge of main into card stopped on conflicts. */
  function merging() {
    const code = tempDir("git-keep");
    git(code, "init", "-q", "-b", "main");
    git(code, "config", "user.name", "t");
    git(code, "config", "user.email", "t@t");
    const commit = (text: string) => {
      writeFileSync(join(code, "a.ts"), `${text} a\n`);
      writeFileSync(join(code, "b.ts"), `${text} b\n`);
      git(code, "add", "-A");
      git(code, "commit", "-qm", text);
    };
    commit("base");
    git(code, "checkout", "-q", "-b", BRANCH);
    commit("card");
    git(code, "checkout", "-q", "main");
    commit("main");
    git(code, "checkout", "-q", BRANCH);
    expect(() => git(code, "merge", "-q", "main")).toThrow();
    return code;
  }

  it("concludes a fully resolved merge on the branch", async () => {
    const code = merging();
    writeFileSync(join(code, "a.ts"), "both a\n");
    writeFileSync(join(code, "b.ts"), "both b\n");
    git(code, "add", "-A");

    expect(await new Git(code).keepWork("wip: kept")).toBe(true);

    expect(git(code, "show", `${BRANCH}:a.ts`)).toBe("both a\n");
    expect(git(code, "rev-list", "--merges", "--count", BRANCH).trim()).toBe("1");
  });

  it("snapshots a half resolved merge on a ref, leaving the merge as it is", async () => {
    const code = merging();
    writeFileSync(join(code, "a.ts"), "both a\n");
    git(code, "add", "a.ts");
    const before = git(code, "status", "--porcelain");

    expect(await new Git(code).keepWork("wip: kept")).toBe(true);

    expect(git(code, "status", "--porcelain")).toBe(before);
    expect(git(code, "show", `refs/boros/kept/${BRANCH}:a.ts`)).toBe("both a\n");
    expect(await new Git(code).readKept(BRANCH)).toMatchObject({ op: "merge", undecided: ["b.ts"] });
  });

  it("refuses a folder that is not a worktree of its own", async () => {
    const code = merging();
    mkdirSync(join(code, "inside"));

    await expect(new Git(join(code, "inside")).keepWork("wip: kept")).rejects.toThrow("not a git worktree");
  });
});

describe("a worktree whose repository is gone (FIX-130)", () => {
  it("is told apart from a valid worktree and from a folder without a gitfile", () => {
    const r = repo();
    const worktree = join(r.code, "..", "wt");
    git(r.code, "worktree", "add", "-q", worktree);
    expect(brokenWorktree(worktree)).toBe(false);
    expect(brokenWorktree(r.code)).toBe(false);
    expect(brokenWorktree(join(r.code, "..", "none"))).toBe(false);

    writeFileSync(join(worktree, ".git"), "gitdir: ../gone/.git/worktrees/wt\n");

    expect(brokenWorktree(worktree)).toBe(true);
  });

  it("is moved aside without its dependencies, never following a link out of it", () => {
    const root = tempDir("git-aside");
    const from = join(root, "wt");
    mkdirSync(join(from, "apps/a/node_modules"), { recursive: true });
    mkdirSync(join(root, "elsewhere/node_modules"), { recursive: true });
    writeFileSync(join(from, "apps/a/file.ts"), "kept\n");
    symlinkSync(join(root, "elsewhere"), join(from, "link"));

    setWorktreeAside(from, join(root, "salvage/wt"));

    expect(existsSync(from)).toBe(false);
    expect(readFileSync(join(root, "salvage/wt/apps/a/file.ts"), "utf8")).toBe("kept\n");
    expect(existsSync(join(root, "salvage/wt/apps/a/node_modules"))).toBe(false);
    expect(existsSync(join(root, "elsewhere/node_modules"))).toBe(true);
  });
});

describe("a worktree removal cut short (FIX-194)", () => {
  const BRANCH = "feat/x";
  const TRACKED = "tracked.txt";

  /** A clone and a worktree of it on its own branch, holding one tracked file. */
  function added(): { code: string; worktree: string; tip: () => string } {
    const { code } = repo();
    // keepWork commits with the repository's own identity, and CI has no global one.
    git(code, "config", "user.name", "t");
    git(code, "config", "user.email", "t@t");
    writeFileSync(join(code, TRACKED), "tracked\n");
    git(code, "add", "-A");
    git(code, "commit", "-qm", "a tracked file");
    const worktree = join(code, "..", "wt");
    git(code, "worktree", "add", "-q", "-b", BRANCH, worktree);
    return { code, worktree, tip: () => git(code, "rev-parse", BRANCH).trim() };
  }

  /** The removal does `partly` to the folder and the process ends before git is done. */
  async function cutShort(code: string, worktree: string, partly: () => void): Promise<void> {
    const real = Git.prototype.tryRun;
    const spy = vi.spyOn(Git.prototype, "tryRun").mockImplementation(async function (this: Git, ...args) {
      if (args[1] !== "remove") return real.apply(this, args);
      partly();
      throw new Error("killed");
    });
    try {
      await expect(new Git(code).removeWorktree(worktree)).rejects.toThrow("killed");
    } finally {
      spy.mockRestore();
    }
  }

  it("keeps nothing of a folder with files missing", async () => {
    const { code, worktree, tip } = added();
    const before = tip();
    await cutShort(code, worktree, () => rmSync(join(worktree, TRACKED)));

    expect(await new Git(worktree).keepWork("wip: kept")).toBe(false);

    expect(tip()).toBe(before);
  });

  it("keeps the new work of the folder once it is made whole for another run", async () => {
    const { code, worktree } = added();
    await cutShort(code, worktree, () => rmSync(join(worktree, TRACKED)));

    await new Git(worktree).detach();
    await new Git(worktree).switchTo(BRANCH, null);
    writeFileSync(join(worktree, "new.txt"), "new\n");

    expect(existsSync(join(worktree, TRACKED))).toBe(true);
    expect(await new Git(worktree).keepWork("wip: kept")).toBe(true);
    expect(git(code, "show", `${BRANCH}:new.txt`)).toBe("new\n");
  });

  /** Installed dependencies at the root and in a nested package of the worktree. */
  function installed(worktree: string): string[] {
    const folders = [join(worktree, "node_modules"), join(worktree, "apps/a/node_modules")];
    for (const f of folders) {
      mkdirSync(f, { recursive: true });
      writeFileSync(join(f, "dep.js"), "dep\n");
    }
    return folders;
  }

  it("drops the installed dependencies, root and nested, when the folder is reused", async () => {
    const { code, worktree } = added();
    const folders = installed(worktree);
    await cutShort(code, worktree, () => rmSync(join(worktree, TRACKED)));

    await new Git(worktree).detach();

    for (const f of folders) expect(existsSync(f)).toBe(false);
  });

  it("keeps the installed dependencies of a folder no removal cut short", async () => {
    const { worktree } = added();
    const folders = installed(worktree);

    await new Git(worktree).detach();

    for (const f of folders) expect(existsSync(f)).toBe(true);
  });

  it("keeps the work of a worktree added later into the same folder", async () => {
    const { code, worktree } = added();
    await cutShort(code, worktree, () => {
      rmSync(join(worktree, TRACKED));
      // Moved, not deleted: its inode stays taken, so the new `.git` file cannot get the same one.
      renameSync(join(worktree, ".git"), join(code, "..", "old-gitfile"));
    });
    git(code, "worktree", "prune");
    git(code, "worktree", "add", "-q", "-f", worktree, BRANCH);
    writeFileSync(join(worktree, "new.txt"), "new\n");

    expect(await new Git(worktree).keepWork("wip: kept")).toBe(true);
  });

  it("finishes the removal of a folder that lost its .git file", async () => {
    const { code, worktree } = added();
    await cutShort(code, worktree, () => rmSync(join(worktree, ".git")));
    expect(await new Git(worktree).keepWork("wip: kept")).toBe(false);

    await new Git(code).removeWorktree(worktree);

    expect(existsSync(worktree)).toBe(false);
    expect(existsSync(`${worktree}.boros-removing`)).toBe(false);
  });

  it("never deletes a folder that is not a linked worktree", async () => {
    const { code } = repo();
    const folder = join(code, "..", "plain");
    mkdirSync(folder);
    writeFileSync(join(folder, "own.txt"), "own\n");

    await new Git(code).removeWorktree(folder);

    expect(existsSync(join(folder, "own.txt"))).toBe(true);
  });
});

describe("followOrigin", () => {
  /** A clone whose origin's main moved on by one commit that adds `file`. */
  function behind(file = "new.txt"): string {
    const { code, remote } = repo();
    const other = join(code, "..", "other");
    git(join(code, ".."), "clone", "-q", remote, other);
    writeFileSync(join(other, file), "theirs\n");
    git(other, "add", "-f", file);
    git(other, "commit", "-qm", "theirs");
    git(other, "push", "-q", "origin", "main");
    return code;
  }
  const commitOf = (code: string) => git(code, "rev-parse", "HEAD").trim();

  it("fast-forwards a clean checkout of the default branch", async () => {
    const code = behind();

    expect(await new Git(code).followOrigin()).toEqual({ kind: "current" });
    expect(readFileSync(join(code, "new.txt"), "utf8")).toBe("theirs\n");
  });

  it("leaves a checkout with its own commits that origin lacks too", async () => {
    const code = behind();
    git(code, "commit", "-q", "--allow-empty", "-m", "mine");
    const before = commitOf(code);

    expect(await new Git(code).followOrigin()).toMatchObject({ reason: "diverged", behind: 1 });
    expect(commitOf(code)).toBe(before);
  });

  it("never replaces an ignored file the branch now tracks", async () => {
    const code = behind(".env");
    writeFileSync(join(code, ".git", "info", "exclude"), ".env\n");
    writeFileSync(join(code, ".env"), "mine\n");

    expect(await new Git(code).followOrigin()).toMatchObject({ reason: "refused", behind: 1 });
    expect(readFileSync(join(code, ".env"), "utf8")).toBe("mine\n");
  });

  it("never runs the repository's hooks", async () => {
    const code = behind();
    const ran = join(code, "..", "hook-ran");
    writeFileSync(join(code, ".git", "hooks", "post-merge"), `#!/bin/sh\ntouch '${ran}'\n`, { mode: 0o755 });

    await new Git(code).followOrigin();

    expect(existsSync(ran)).toBe(false);
  });

  it("leaves a detached checkout detached", async () => {
    const code = behind();
    git(code, "checkout", "-q", "--detach");

    expect(await new Git(code).followOrigin()).toMatchObject({ reason: "branch", branch: null, behind: 1 });
  });

  it("knows an origin from a checkout and from its linked worktree", () => {
    const code = behind();
    const worktree = join(code, "..", "linked");
    git(code, "worktree", "add", "-q", "-b", "other", worktree);

    expect([hasOrigin(code), hasOrigin(worktree)]).toEqual([true, true]);
    git(code, "remote", "remove", "origin");
    expect([hasOrigin(code), hasOrigin(worktree)]).toEqual([false, false]);
  });

  it("does nothing without an origin", async () => {
    const code = behind();
    git(code, "remote", "remove", "origin");

    expect(await new Git(code).followOrigin()).toEqual({ kind: "no_origin" });
  });
});

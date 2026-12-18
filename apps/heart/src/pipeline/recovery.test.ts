import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Card } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { Db } from "../db/database";
import { Git } from "../git";
import {
  type BlockCause,
  backoffMs,
  blockedWhy,
  cardStart,
  conflictProtocol,
  digestWhy,
  finishRebase,
  integrateOnto,
  RecoveryStore,
  rebaseOnto,
  regenerateLockfiles,
  restoreKept,
  stopComment,
  unusedBranch,
  waitDependencies,
} from "./recovery";

const brain = join(import.meta.dirname, "../../../../brain");

function store(start = "2026-12-08T10:00:00.000Z") {
  const file = join(tempDir("recovery"), "state.db");
  let now = new Date(start);
  const clock = {
    advance: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
  };
  const db = new Db(file);
  return { db, file, clock, recovery: new RecoveryStore(db, () => now), now: () => now };
}

/** Block a card for `cause` the way the runner does: plan, then record. */
function block(r: RecoveryStore, cause: BlockCause, reason = "it broke") {
  const plan = r.plan("app", "APP-1", cause);
  r.record("app", "APP-1", cause, reason, plan);
  return plan;
}

describe("the backoff of automatic retries", () => {
  it("doubles from 10 seconds and stops at 5 minutes", () => {
    expect([1, 2, 3, 4, 5, 6, 7].map(backoffMs)).toEqual([
      10_000, 20_000, 40_000, 80_000, 160_000, 300_000, 300_000,
    ]);
  });
});

describe("what follows a stop", () => {
  it("retries a crash 3 times, each at an absolute due time after the stop, then sends it to the digest", () => {
    const { recovery, clock } = store();
    const plans = [block(recovery, "crash"), block(recovery, "crash"), block(recovery, "crash")];
    expect(plans).toEqual([
      { kind: "retry", attempt: 1, of: 3, dueAt: "2026-12-08T10:00:10.000Z" },
      { kind: "retry", attempt: 2, of: 3, dueAt: "2026-12-08T10:00:20.000Z" },
      { kind: "retry", attempt: 3, of: 3, dueAt: "2026-12-08T10:00:40.000Z" },
    ]);
    clock.advance(60_000);
    expect(block(recovery, "crash").kind).toBe("digest");
    expect(recovery.pending("app", "APP-1")).toBe(false);
  });

  it.each([
    ["ci_failed", 1],
    ["no_changes", 1],
    ["fang_blocked", 1],
    ["ci_cancelled", 3],
    ["conflict", 3],
    ["out_of_scope", 3],
    ["review_exhausted", 0],
    ["budget_exhausted", 0],
    ["stalled", 3],
    ["attempt_cap", 0],
  ] as const)("gives cause %s %i automatic retries", (cause, retries) => {
    const { recovery } = store();
    const kinds = Array.from({ length: retries + 1 }, () => block(recovery, cause).kind);
    expect(kinds).toEqual([...Array(retries).fill("retry"), "digest"]);
  });

  it("counts attempts per cause", () => {
    const { recovery } = store();
    block(recovery, "fang_blocked");
    expect(block(recovery, "no_changes")).toMatchObject({ kind: "retry", attempt: 1 });
    expect(recovery.get("app", "APP-1")?.attempts).toEqual({ fang_blocked: 1, no_changes: 1 });
  });

  it("keeps a pending retry across a restart and reports it due only once its time came", () => {
    const { db, file, clock, now } = store();
    block(new RecoveryStore(db, now), "crash");
    db.close();
    const again = new RecoveryStore(new Db(file), now);
    expect(again.pending("app", "APP-1")).toBe(true);
    clock.advance(9_999);
    expect(again.due()).toEqual([]);
    clock.advance(1);
    expect(again.due().map((r) => [r.card, r.cause, r.reason])).toEqual([["APP-1", "crash", "it broke"]]);
  });

  it("forgets the pending retry once started, keeping the attempts", () => {
    const { recovery, clock } = store();
    block(recovery, "conflict");
    recovery.clearPending("app", "APP-1");
    clock.advance(600_000);
    expect(recovery.due()).toEqual([]);
    expect(recovery.get("app", "APP-1")?.attempts).toEqual({ conflict: 1 });
  });

  it("makes cards blocked by a cause that went away due now, past their attempt limit (FIX-97)", () => {
    const { recovery } = store();
    for (let i = 0; i < 4; i++) block(recovery, "ci_cancelled");
    expect(recovery.pending("app", "APP-1")).toBe(false);
    expect(recovery.resumeNow("app", ["ci_failed"])).toEqual([]);
    expect(recovery.resumeNow("app", ["ci_cancelled"])).toEqual(["APP-1"]);
    expect(recovery.due().map((r) => r.card)).toEqual(["APP-1"]);
    expect(recovery.get("app", "APP-1")?.attempts).toEqual({ ci_cancelled: 3 });
  });

  it("forgets everything when dropped", () => {
    const { recovery } = store();
    block(recovery, "crash");
    recovery.drop("app", "APP-1");
    expect(recovery.get("app", "APP-1")).toBeNull();
  });
});

describe("what the issue and the digest say", () => {
  it("names the cause and the automatic retry in the stop comment", () => {
    const text = stopComment("ci_cancelled", "CI was cancelled.", {
      kind: "retry",
      attempt: 2,
      of: 3,
      dueAt: "2026-12-08T10:00:20.000Z",
    });
    expect(text).toContain("**Cause:** `ci_cancelled`");
    expect(text).toContain("CI was cancelled.");
    expect(text).toContain("attempt 2 of 3");
  });

  it("says the digest lists a stop without a retry", () => {
    const text = stopComment("review_exhausted", "Review still requests changes.", {
      kind: "digest",
      why: "cause review_exhausted has no automatic retry",
    });
    expect(text).toContain("**Cause:** `review_exhausted`");
    expect(text).toContain("The digest lists it.");
  });

  it("lists the cause, the attempts and the last stop reason in the digest", () => {
    const { recovery } = store();
    block(recovery, "fang_blocked", "the tool is missing");
    block(recovery, "fang_blocked", "the tool is still missing");
    const record = recovery.get("app", "APP-1");
    if (!record) throw new Error("no record");
    const why = digestWhy(record);
    expect(why).toContain("cause fang_blocked");
    expect(why).toContain("1 automatic retry");
    expect(why).toContain("Last stop: the tool is still missing");
  });

  it("says when a card's pending automatic retry is due, for the run summary", () => {
    const { recovery } = store();
    block(recovery, "crash", "the session died");
    const record = recovery.get("app", "APP-1");
    if (!record) throw new Error("no record");
    const why = blockedWhy(record);
    expect(why).toContain("cause crash, automatic retry 1 due at 2026-12-08T10:00:10.000Z");
    expect(why).toContain("Last stop: the session died");
  });

  it("reads the conflict protocol from the brain", () => {
    expect(conflictProtocol(brain)).toContain("# Conflict protocol");
    expect(conflictProtocol(tempDir("no-brain"))).toBe("");
  });
});

describe("rebasing a card's branch", () => {
  function repo() {
    const dir = tempDir("rebase");
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: dir, stdio: "pipe" }).toString().trim();
    git("init", "-q", "-b", "main");
    git("config", "user.name", "t");
    git("config", "user.email", "t@t");
    const commit = (file: string, text: string, message: string) => {
      writeFileSync(join(dir, file), text);
      git("add", "-A");
      git("commit", "-qm", message);
    };
    commit("a.ts", "base\n", "init");
    git("checkout", "-q", "-b", "card");
    commit("a.ts", "card one\n", "one");
    commit("b.ts", "b\n", "two");
    git("checkout", "-q", "main");
    return { dir, git, commit, card: () => git("checkout", "-q", "card") };
  }

  it("does nothing when the branch already holds the default branch", async () => {
    const r = repo();
    r.card();
    expect(await rebaseOnto(new Git(r.dir), "main", "feat(APP-1): card")).toEqual({
      moved: false,
      conflicts: [],
    });
  });

  it("rebases cleanly when nothing conflicts", async () => {
    const r = repo();
    r.commit("c.ts", "c\n", "other card");
    r.card();
    expect(await rebaseOnto(new Git(r.dir), "main", "feat(APP-1): card")).toEqual({
      moved: true,
      conflicts: [],
    });
    expect(r.git("ls-files")).toContain("c.ts");
  });

  it("stops on the squashed commit with the conflicted files, and finishes once they are resolved", async () => {
    const r = repo();
    r.commit("a.ts", "main changed it\n", "other card");
    r.card();
    const git = new Git(r.dir);
    const step = await rebaseOnto(git, "main", "feat(APP-1): card");
    expect(step).toEqual({ moved: true, conflicts: ["a.ts"] });
    expect(await finishRebase(git, r.dir, step.conflicts)).toEqual(["a.ts"]);

    writeFileSync(join(r.dir, "a.ts"), "main changed it\ncard one\n");
    expect(await finishRebase(git, r.dir, step.conflicts)).toEqual([]);
    expect(readFileSync(join(r.dir, "a.ts"), "utf8")).toBe("main changed it\ncard one\n");
    expect(r.git("log", "--format=%s", "main..HEAD")).toBe("feat(APP-1): card");
    expect(r.git("ls-files")).toContain("b.ts");
  });
});

describe("early integration of a card's branch (FIX-138)", () => {
  function repo() {
    const dir = tempDir("integrate");
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: dir, stdio: "pipe" }).toString().trim();
    git("init", "-q", "-b", "main");
    git("config", "user.name", "t");
    git("config", "user.email", "t@t");
    mkdirSync(join(dir, "db/migrations"), { recursive: true });
    const commit = (files: Record<string, string>, message: string) => {
      for (const [file, text] of Object.entries(files)) writeFileSync(join(dir, file), text);
      git("add", "-A");
      git("commit", "-qm", message);
    };
    commit(
      {
        "db/migrations/0001-init.ts": "export default { version: 1 };\n",
        "db/migrations.ts": 'import m1 from "./migrations/0001-init";\n',
        "a.ts": "base\n",
      },
      "init",
    );
    return { dir, git, commit };
  }

  it("renumbers the branch's new migration after the default branch's, as the merge does, and rebases", async () => {
    const r = repo();
    r.git("checkout", "-q", "-b", "card");
    r.commit(
      {
        "db/migrations/0002-card.ts": "export default { version: 2 };\n",
        "db/migrations.ts":
          'import m1 from "./migrations/0001-init";\nimport m2 from "./migrations/0002-card";\n',
      },
      "card migration",
    );
    r.git("checkout", "-q", "main");
    r.commit(
      {
        "db/migrations/0002-other.ts": "export default { version: 2 };\n",
        "db/migrations.ts":
          'import m1 from "./migrations/0001-init";\nimport m2 from "./migrations/0002-other";\n',
      },
      "another card's migration",
    );
    r.git("checkout", "-q", "card");
    const step = await integrateOnto(new Git(r.dir), r.dir, "main", "feat(APP-1): card");
    expect(step).toEqual({
      moved: true,
      conflicts: [],
      renumbered: [{ from: "db/migrations/0002-card.ts", to: "db/migrations/0003-card.ts" }],
    });
    expect(r.git("ls-files", "db/migrations")).toBe(
      ["db/migrations/0001-init.ts", "db/migrations/0002-other.ts", "db/migrations/0003-card.ts"].join("\n"),
    );
    expect(readFileSync(join(r.dir, "db/migrations/0003-card.ts"), "utf8")).toContain("version: 3");
    const registry = readFileSync(join(r.dir, "db/migrations.ts"), "utf8");
    expect(registry).toContain("./migrations/0002-other");
    expect(registry).toContain("./migrations/0003-card");
    expect(r.git("merge-base", "--is-ancestor", "main", "HEAD")).toBe("");
  });

  it("stops on its conflicts for the fang, like the conflict remedy", async () => {
    const r = repo();
    r.git("checkout", "-q", "-b", "card");
    r.commit({ "a.ts": "card\n" }, "card");
    r.git("checkout", "-q", "main");
    r.commit({ "a.ts": "main\n" }, "another card");
    r.git("checkout", "-q", "card");
    expect(await integrateOnto(new Git(r.dir), r.dir, "main", "feat(APP-1): card")).toEqual({
      moved: true,
      conflicts: ["a.ts"],
      renumbered: [],
    });
  });

  it("leaves a branch that already sits on the default branch as it is", async () => {
    const r = repo();
    r.git("checkout", "-q", "-b", "card");
    r.commit({ "b.ts": "b\n" }, "card");
    const head = r.git("rev-parse", "HEAD");
    expect(await integrateOnto(new Git(r.dir), r.dir, "main", "feat(APP-1): card")).toEqual({
      moved: false,
      conflicts: [],
      renumbered: [],
    });
    expect(r.git("rev-parse", "HEAD")).toBe(head);
  });
});

describe("giving a kept resolution back (FIX-137)", () => {
  /** A rebase stopped on a.ts, resolved and staged, then kept and left. */
  async function keptRebase() {
    const dir = tempDir("kept");
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: dir, stdio: "pipe" }).toString().trim();
    git("init", "-q", "-b", "main");
    git("config", "user.name", "t");
    git("config", "user.email", "t@t");
    const commit = (file: string, text: string) => {
      writeFileSync(join(dir, file), text);
      git("add", "-A");
      git("commit", "-qm", `change ${file}`);
    };
    commit("a.ts", "base\n");
    git("checkout", "-q", "-b", "card");
    commit("a.ts", "card\n");
    git("checkout", "-q", "main");
    commit("a.ts", "main\n");
    git("checkout", "-q", "card");
    const repo = new Git(dir);
    await rebaseOnto(repo, "main", "feat: card");
    writeFileSync(join(dir, "a.ts"), "main and card\n");
    git("add", "a.ts");
    await repo.keepWork("wip: kept");
    git("rebase", "--abort");
    return { dir, git, commit, repo };
  }

  it("restores it when the same conflict comes back", async () => {
    const r = await keptRebase();
    await rebaseOnto(r.repo, "main", "feat: card");

    expect(await restoreKept(r.repo, "card")).toEqual(["a.ts"]);

    expect(readFileSync(join(r.dir, "a.ts"), "utf8")).toBe("main and card\n");
    expect(r.git("diff", "--name-only", "--diff-filter=U")).toBe("");
  });

  it("leaves a file the default branch changed since to be resolved again", async () => {
    const r = await keptRebase();
    r.git("checkout", "-q", "main");
    r.commit("a.ts", "main again\n");
    r.git("checkout", "-q", "card");
    await rebaseOnto(r.repo, "main", "feat: card");

    expect(await restoreKept(r.repo, "card")).toEqual([]);

    expect(r.git("diff", "--name-only", "--diff-filter=U")).toBe("a.ts");
  });
});

describe("a lockfile conflict in the conflict remedy (FIX-87)", () => {
  /** main and the card both add a dependency: package.json merges, pnpm-lock.yaml conflicts. */
  function lockRepo() {
    const dir = tempDir("lockfile");
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: dir, stdio: "pipe" }).toString().trim();
    git("init", "-q", "-b", "main");
    git("config", "user.name", "t");
    git("config", "user.email", "t@t");
    const commit = (files: Record<string, string>, message: string) => {
      for (const [f, text] of Object.entries(files)) writeFileSync(join(dir, f), text);
      git("add", "-A");
      git("commit", "-qm", message);
    };
    const pkg = (deps: string[]) =>
      `{\n  "name": "x",\n  "dependencies": {\n${deps.map((d) => `    "${d}": "1"`).join(",\n")}\n  },\n\n\n  "private": true\n}\n`;
    commit({ "package.json": pkg(["base"]), "pnpm-lock.yaml": "deps:\n  base: 1\n" }, "init");
    git("checkout", "-q", "-b", "card");
    commit(
      {
        "package.json": pkg(["base"]).replace('"private"', '"description": "card",\n  "private"'),
        "pnpm-lock.yaml": "deps:\n  base: 1\n  card: 1\n",
      },
      "card adds a dependency",
    );
    git("checkout", "-q", "main");
    commit({ "pnpm-lock.yaml": "deps:\n  base: 1\n  main: 1\n" }, "another card adds one");
    git("checkout", "-q", "card");
    return { dir, git };
  }

  it("regenerates the lockfile from the default branch's with the package manager, and the rebase finishes", async () => {
    const r = lockRepo();
    const git = new Git(r.dir);
    const step = await rebaseOnto(git, "main", "feat(APP-1): card");
    expect(step.conflicts).toEqual(["pnpm-lock.yaml"]);
    const calls: Array<{ cmd: string; args: string[]; cwd: string }> = [];
    const result = await regenerateLockfiles(git, r.dir, step.conflicts, async (cmd, args, cwd) => {
      calls.push({ cmd, args, cwd });
      // The package manager starts from main's lockfile and adds what the card's manifest needs.
      const lock = readFileSync(join(cwd, "pnpm-lock.yaml"), "utf8");
      writeFileSync(join(cwd, "pnpm-lock.yaml"), `${lock}  card: 1\n`);
      return { ok: true, out: "" };
    });
    expect(result).toEqual({ regenerated: ["pnpm-lock.yaml"], left: [], failures: [] });
    expect(calls).toEqual([
      { cmd: "pnpm", args: ["install", "--lockfile-only", "--ignore-scripts"], cwd: join(r.dir, ".") },
    ]);
    expect(await finishRebase(git, r.dir, result.regenerated)).toEqual([]);
    expect(readFileSync(join(r.dir, "pnpm-lock.yaml"), "utf8")).toBe(
      "deps:\n  base: 1\n  main: 1\n  card: 1\n",
    );
    expect(r.git("log", "--format=%s", "main..HEAD")).toBe("feat(APP-1): card");
  });

  it("leaves the lockfile to the fang when the package manager fails", async () => {
    const r = lockRepo();
    const git = new Git(r.dir);
    const step = await rebaseOnto(git, "main", "feat(APP-1): card");
    const result = await regenerateLockfiles(git, r.dir, step.conflicts, async () => ({
      ok: false,
      out: "ERR_PNPM_OFFLINE",
    }));
    expect(result.regenerated).toEqual([]);
    expect(result.left).toEqual(["pnpm-lock.yaml"]);
    expect(result.failures[0]).toContain("ERR_PNPM_OFFLINE");
    expect(readFileSync(join(r.dir, "pnpm-lock.yaml"), "utf8")).toContain("<<<<<<<");
  });

  it("leaves other files and a lockfile whose manifest conflicts to the fang", async () => {
    const r = lockRepo();
    const git = new Git(r.dir);
    const result = await regenerateLockfiles(
      git,
      r.dir,
      ["package.json", "pnpm-lock.yaml", "a.ts"],
      async () => {
        throw new Error("must not run");
      },
    );
    expect(result).toEqual({
      regenerated: [],
      left: ["package.json", "pnpm-lock.yaml", "a.ts"],
      failures: [],
    });
  });
});

const BRANCH = "feat/APP-1-card";

/** A clone with a bare origin and the card's branch, at one commit past main. */
function repos({ pushed }: { pushed: boolean }) {
  const root = tempDir("recovery");
  const origin = join(root, "origin.git");
  const code = join(root, "code");
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  git(root, "clone", "-q", origin, code);
  git(code, "config", "user.name", "t");
  git(code, "config", "user.email", "t@t");
  git(code, "commit", "-q", "--allow-empty", "-m", "init");
  git(code, "push", "-q", "origin", "HEAD:main");
  git(code, "checkout", "-q", "-b", BRANCH);
  git(code, "commit", "-q", "--allow-empty", "-m", "work");
  if (pushed) git(code, "push", "-q", "origin", BRANCH);
  git(code, "checkout", "-q", "main");
  return { code, git, work: git(code, "rev-parse", BRANCH) };
}

describe("where a card's run starts", () => {
  it.each([
    ["a run after a restart", { retry: false, fresh: false }],
    ["a retry", { retry: true, fresh: false }],
  ])("%s continues on the remote branch, even when the local one is gone", async (_, opts) => {
    const r = repos({ pushed: true });
    r.git(r.code, "branch", "-D", BRANCH);
    expect(await cardStart(new Git(r.code), BRANCH, opts)).toEqual({
      kind: "resume",
      ref: `refs/remotes/origin/${BRANCH}`,
      remote: r.work,
    });
  });

  it("a run after a restart keeps local commits that only add to the remote branch", async () => {
    const r = repos({ pushed: true });
    r.git(r.code, "checkout", "-q", BRANCH);
    r.git(r.code, "commit", "-q", "--allow-empty", "-m", "wip");
    expect(await cardStart(new Git(r.code), BRANCH, { retry: false, fresh: false })).toMatchObject({
      kind: "resume",
      ref: `refs/heads/${BRANCH}`,
    });
  });

  it("a new run starts fresh when the branch was never pushed; a retry keeps it", async () => {
    const r = repos({ pushed: false });
    const git = new Git(r.code);
    expect(await cardStart(git, BRANCH, { retry: false, fresh: false })).toEqual({ kind: "fresh" });
    expect(await cardStart(git, BRANCH, { retry: true, fresh: false })).toEqual({
      kind: "resume",
      ref: `refs/heads/${BRANCH}`,
      remote: null,
    });
  });

  it("only a restart from scratch starts fresh while the remote branch exists", async () => {
    const r = repos({ pushed: true });
    expect(await cardStart(new Git(r.code), BRANCH, { retry: true, fresh: true })).toEqual({ kind: "fresh" });
  });
});

describe("the branch of a card restarted from scratch", () => {
  it("is the name itself when no branch has it", async () => {
    const r = repos({ pushed: true });
    expect(await unusedBranch(new Git(r.code), "feat/APP-1-other")).toBe("feat/APP-1-other");
  });

  it("gets a number when the name is taken on the remote, never reusing the old branch", async () => {
    const r = repos({ pushed: true });
    r.git(r.code, "branch", "-D", BRANCH);
    expect(await unusedBranch(new Git(r.code), BRANCH)).toBe(`${BRANCH}-2`);
    r.git(r.code, "branch", `${BRANCH}-2`, "main");
    expect(await unusedBranch(new Git(r.code), BRANCH)).toBe(`${BRANCH}-3`);
  });
});

describe("a free retry after a red main (FIX-110)", () => {
  it("retries at once a card main's red CI stopped, giving back the attempt its pending retry was charged", () => {
    const { recovery } = store();
    block(recovery, "ci_failed");
    expect(recovery.get("app", "APP-1")?.attempts).toEqual({ ci_failed: 1 });
    expect(recovery.retryFree("app", "APP-1", ["ci_failed", "conflict"], "2026-12-08T09:00:00.000Z")).toBe(
      true,
    );
    const record = recovery.get("app", "APP-1");
    expect(record?.attempts).toEqual({ ci_failed: 0 });
    expect(record?.dueAt).toBe("2026-12-08T10:00:00.000Z");
    expect(recovery.due().map((d) => d.card)).toEqual(["APP-1"]);
  });

  it("leaves a card stopped before the incident or for another cause", () => {
    const { recovery } = store();
    block(recovery, "ci_failed");
    expect(recovery.retryFree("app", "APP-1", ["ci_failed"], "2026-12-08T11:00:00.000Z")).toBe(false);
    block(recovery, "crash");
    expect(recovery.retryFree("app", "APP-1", ["ci_failed", "conflict"], "2026-12-08T09:00:00.000Z")).toBe(
      false,
    );
  });
});

describe("cards blocked by an exhausted review before the rescue round (HEART-112)", () => {
  it("schedules each one retry, due now, counted as its cause's attempt", () => {
    const { recovery } = store();
    block(recovery, "review_exhausted", "Review still requests changes");
    expect(recovery.get("app", "APP-1")?.dueAt).toBeNull();
    expect(recovery.due().map((d) => d.card)).toEqual(["APP-1"]);
    expect(recovery.get("app", "APP-1")).toMatchObject({
      attempts: { review_exhausted: 1 },
      dueAt: "2026-12-08T10:00:00.000Z",
    });
  });

  it("never schedules a card twice", () => {
    const { recovery } = store();
    block(recovery, "review_exhausted");
    recovery.due();
    recovery.clearPending("app", "APP-1");
    block(recovery, "review_exhausted");
    expect(recovery.due()).toEqual([]);
  });

  it("skips a card whose rescue round was spent, also in a reopened database", () => {
    const { recovery, db, file } = store();
    recovery.spendRescue("app", "APP-1");
    block(recovery, "review_exhausted");
    db.close();
    const reopened = new RecoveryStore(new Db(file));
    expect(reopened.rescueUsed("app", "APP-1")).toBe(true);
    expect(reopened.due()).toEqual([]);
  });

  it("leaves cards blocked for other causes without a retry alone", () => {
    const { recovery } = store();
    block(recovery, "budget_exhausted");
    expect(recovery.due()).toEqual([]);
  });
});

describe("waitDependencies", () => {
  const card = (id: string, dependsOn: string[] = [], status: Card["status"] = "ready") => ({
    id,
    dependsOn,
    status,
  });

  it("adds the named cards the card does not depend on yet, done ones too", () => {
    const cards = [card("A-1", ["A-2"]), card("A-2"), card("A-3"), card("A-4", [], "done")];
    expect(waitDependencies(cards, "A-1", ["A-2", "A-3", "A-3", "A-4"])).toEqual({
      add: ["A-3", "A-4"],
      cycles: [],
    });
  });

  it("leaves out unknown and cancelled cards and the card itself", () => {
    const cards = [card("A-1"), card("A-2", [], "cancelled")];
    expect(waitDependencies(cards, "A-1", ["A-1", "A-2", "A-9"])).toEqual({ add: [], cycles: [] });
  });

  it("refuses a dependency that would close a cycle, through any number of cards", () => {
    const cards = [card("A-1"), card("A-2", ["A-3"]), card("A-3", ["A-1"])];
    expect(waitDependencies(cards, "A-1", ["A-2"])).toEqual({
      add: [],
      cycles: [["A-1", "A-2", "A-3", "A-1"]],
    });
  });

  it("does not see a cycle through a finished card", () => {
    const cards = [card("A-1"), card("A-2", ["A-1"], "done")];
    expect(waitDependencies(cards, "A-1", ["A-2"])).toEqual({ add: ["A-2"], cycles: [] });
  });
});

describe("arming a retry again after a late blocked-status write", () => {
  it("keeps the scheduled time of a retry that is still pending", () => {
    const { recovery, clock } = store();
    const plan = block(recovery, "stalled");
    clock.advance(6_000);
    expect(recovery.rearm("app", "APP-1", "stalled")).toBe(false);
    expect(recovery.get("app", "APP-1")?.dueAt).toBe(plan.kind === "retry" ? plan.dueAt : "");
    expect(recovery.due()).toEqual([]);
  });

  it("makes a retry the tick dropped due now, keeping its attempt count", () => {
    const { recovery, clock } = store();
    block(recovery, "stalled");
    clock.advance(20_000);
    recovery.clearPending("app", "APP-1");
    expect(recovery.rearm("app", "APP-1", "stalled")).toBe(true);
    expect(recovery.due()).toHaveLength(1);
    expect(recovery.get("app", "APP-1")?.attempts.stalled).toBe(1);
  });
});

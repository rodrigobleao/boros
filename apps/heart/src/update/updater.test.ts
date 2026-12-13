import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { deployGuard, MAX_BOOT_ATTEMPTS } from "./deploy-guard";
import {
  BACKUPS_DIR,
  backupBeforeUpdate,
  DEPLOY_FILE,
  keepEnding,
  pnpmInstall,
  stepResult,
  Updater,
} from "./updater";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();

/** A boros checkout cloned from a bare origin, with one new commit on origin waiting to be pulled. */
function checkout() {
  const root = tempDir("update");
  const origin = join(root, "origin.git");
  const seed = join(root, "seed");
  mkdirSync(seed);
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  git(seed, "init", "-q", "-b", "main");
  git(seed, "config", "user.name", "t");
  git(seed, "config", "user.email", "t@t");
  writeFileSync(join(seed, "a.txt"), "1\n");
  git(seed, "add", "-A");
  git(seed, "commit", "-qm", "one");
  git(seed, "remote", "add", "origin", origin);
  git(seed, "push", "-q", "origin", "main");
  const repo = join(root, "boros");
  git(root, "clone", "-q", origin, repo);
  const from = git(repo, "rev-parse", "HEAD");
  writeFileSync(join(seed, "a.txt"), "2\n");
  git(seed, "commit", "-qam", "two");
  git(seed, "push", "-q", "origin", "main");
  const to = git(seed, "rev-parse", "HEAD");
  const home = join(root, "home");
  mkdirSync(home);
  return { repo, home, from, to, seed };
}

function updater(
  c: ReturnType<typeof checkout>,
  opts: { smoke?: boolean; busy?: boolean; build?: boolean } = {},
) {
  const kv = new Map<string, string>();
  const notes: string[] = [];
  let restarts = 0;
  const steps: string[] = [];
  const u = new Updater({
    repoDir: c.repo,
    home: c.home,
    busy: () => opts.busy ?? false,
    notify: (_e, title, body) => notes.push(`${title}: ${body}`),
    kvGet: (k) => kv.get(k) ?? null,
    kvSet: (k, v) => kv.set(k, v),
    restart: () => {
      steps.push("restart");
      restarts++;
    },
    smoke: async () => ({ ok: opts.smoke ?? true, output: "boom" }),
    install: async () => ({ ok: true, output: "" }),
    build: async () => {
      steps.push("build");
      return { ok: opts.build ?? true, output: "vite failed" };
    },
    checkEveryMs: 0,
    fetchEveryMs: 0,
  });
  return { u, notes, restarts: () => restarts, kv, steps };
}

const boros = (path: string) => ({
  slug: "boros",
  name: "boros",
  repos: [{ name: "boros", path, github: "me/boros" }],
});

// The tests here run many real git processes (about 50 in one test), and on a loaded machine each can take more than a
// second. So no test sets a timeout of its own: all get the 60 s of vitest.config.ts (FIX-125).
describe("self-update (ADR 0014)", () => {
  it("updates after a merge in its own repository, then restarts", async () => {
    const c = checkout();
    const t = updater(c);
    expect(await t.u.maybeUpdate()).toBe("idle");
    t.u.merged({ ...boros(c.repo), slug: "other" });
    expect(await t.u.maybeUpdate()).toBe("idle");
    t.u.merged(boros(c.repo));
    expect(await t.u.maybeUpdate()).toBe("restarting");
    expect(git(c.repo, "rev-parse", "HEAD")).toBe(c.to);
    expect(t.restarts()).toBe(1);
    expect(JSON.parse(readFileSync(join(c.home, DEPLOY_FILE), "utf8"))).toMatchObject({
      from: c.from,
      to: c.to,
      attempts: 0,
    });
  });

  it("restarts once when two ticks reach a due update together, and never again after asking for it", async () => {
    const c = checkout();
    const t = updater(c);
    t.u.merged(boros(c.repo));
    // The loop's tick and a tick an event started overlap: the second runs after the first and finds nothing to do.
    expect(await Promise.all([t.u.maybeUpdate(), t.u.maybeUpdate()])).toEqual(["restarting", "idle"]);
    expect(t.restarts()).toBe(1);
    // The process is ending: a later tick asks for nothing more.
    t.u.merged(boros(c.repo));
    expect(await t.u.maybeUpdate()).toBe("idle");
    expect(t.restarts()).toBe(1);
  });

  it("waits while something runs", async () => {
    const c = checkout();
    const t = updater(c, { busy: true });
    t.u.merged(boros(c.repo));
    expect(await t.u.maybeUpdate()).toBe("waiting");
    expect(git(c.repo, "rev-parse", "HEAD")).toBe(c.from);
  });

  /**
   * An updater whose work and clock the test drives: `busy` cards, an `unsafe` merge, a drain of 10 ms of clock. With
   * `replaces`, it runs under a session supervisor and the update replaces it or not (ADR 0058); `steps` records the
   * checkpoint, the supervisor's stop and the restart in order.
   */
  function draining(c: ReturnType<typeof checkout>, replaces?: boolean | "fails") {
    const s = { busy: true, unsafe: false, now: 1_000, checkpoints: 0, restarts: 0, steps: [] as string[] };
    const u = new Updater({
      repoDir: c.repo,
      home: c.home,
      busy: () => s.busy,
      unsafe: () => s.unsafe,
      checkpoint: async () => {
        s.checkpoints++;
        s.steps.push("checkpoint");
      },
      drainMs: () => 10,
      ...(replaces === undefined
        ? {}
        : {
            replacesSupervisor: async (from: string, to: string) => {
              s.steps.push(`decide ${from === c.from && to === c.to}`);
              if (replaces === "fails") throw new Error("git failed");
              return replaces;
            },
            stopSupervisor: async () => {
              s.steps.push("stop supervisor");
            },
          }),
      now: () => s.now,
      notify: () => {},
      kvGet: () => null,
      kvSet: () => {},
      restart: () => {
        s.restarts++;
        s.steps.push("restart");
      },
      smoke: async () => ({ ok: true, output: "" }),
      install: async () => ({ ok: true, output: "" }),
      build: async () => ({ ok: true, output: "" }),
      checkEveryMs: 0,
      fetchEveryMs: 0,
      settleEveryMs: 0,
    });
    return { u, s };
  }

  it("restarts a heart-only update at once with cards running: no drain, no checkpoint, the supervisor stays", async () => {
    const c = checkout();
    const { u, s } = draining(c, false);
    u.merged(boros(c.repo));
    expect(await u.maybeUpdate()).toBe("restarting");
    expect(u.drain()).toBeNull();
    expect(s.steps).toEqual(["decide true", "restart"]);
    expect(git(c.repo, "rev-parse", "HEAD")).toBe(c.to);
  });

  it("still waits for a merge under way before a heart-only update: a merge runs in the heart", async () => {
    const c = checkout();
    const { u, s } = draining(c, false);
    s.unsafe = true;
    u.merged(boros(c.repo));
    expect(await u.maybeUpdate()).toBe("waiting");
    // Not a drain: no checkpoint deadline is shown.
    expect(u.drain()).toBeNull();
    s.unsafe = false;
    expect(await u.maybeUpdate()).toBe("restarting");
    expect(s.checkpoints).toBe(0);
  });

  it("drains an update that replaces the supervisor, then checkpoints and stops the supervisor before restarting", async () => {
    const c = checkout();
    const { u, s } = draining(c, true);
    u.merged(boros(c.repo));
    expect(await u.maybeUpdate()).toBe("waiting");
    expect(u.drain()).toEqual({ since: 1_000, deadline: 1_010 });
    s.now = 1_011;
    expect(await u.maybeUpdate()).toBe("restarting");
    expect(s.steps).toEqual(["decide true", "checkpoint", "stop supervisor", "restart"]);
  });

  it("stops the supervisor it replaces even when nothing runs", async () => {
    const c = checkout();
    const { u, s } = draining(c, true);
    s.busy = false;
    u.merged(boros(c.repo));
    expect(await u.maybeUpdate()).toBe("restarting");
    expect(s.steps).toEqual(["decide true", "stop supervisor", "restart"]);
  });

  it("drains when it cannot tell whether the update replaces the supervisor", async () => {
    const c = checkout();
    const { u } = draining(c, "fails");
    u.merged(boros(c.repo));
    expect(await u.maybeUpdate()).toBe("waiting");
    expect(u.drain()).toEqual({ since: 1_000, deadline: 1_010 });
  });

  it("holds new work from the merge on and drains until the running work ends", async () => {
    const c = checkout();
    const { u, s } = draining(c);
    expect(u.holding()).toBe(false);
    u.merged(boros(c.repo));
    expect(u.holding()).toBe(true);
    expect(await u.maybeUpdate()).toBe("waiting");
    expect(u.drain()).toEqual({ since: 1_000, deadline: 1_010 });
    s.busy = false;
    expect(await u.maybeUpdate()).toBe("restarting");
    expect(s.checkpoints).toBe(0);
    expect(s.restarts).toBe(1);
    expect(u.drain()).toBeNull();
  });

  it("checkpoints running cards past the drain deadline and restarts", async () => {
    const c = checkout();
    const { u, s } = draining(c);
    u.merged(boros(c.repo));
    expect(await u.maybeUpdate()).toBe("waiting");
    s.now = 1_010;
    expect(await u.maybeUpdate()).toBe("restarting");
    expect(s.checkpoints).toBe(1);
    expect(s.restarts).toBe(1);
    expect(git(c.repo, "rev-parse", "HEAD")).toBe(c.to);
  });

  it("waits for a merge past the drain deadline: a merge is never checkpointed", async () => {
    const c = checkout();
    const { u, s } = draining(c);
    u.merged(boros(c.repo));
    s.unsafe = true;
    await u.maybeUpdate();
    s.now = 5_000;
    expect(await u.maybeUpdate()).toBe("waiting");
    s.unsafe = false;
    expect(await u.maybeUpdate()).toBe("restarting");
  });

  it("drains for a checkout moved by something else, without looking at it again", async () => {
    const c = checkout();
    const { u, s } = draining(c);
    await u.maybeUpdate();
    git(c.repo, "pull", "-q", "--ff-only");
    expect(await u.maybeUpdate()).toBe("waiting");
    expect(u.holding()).toBe(true);
    s.busy = false;
    expect(await u.maybeUpdate()).toBe("restarting");
  });

  it("stays on the old version when the new one does not load, and does not retry it", async () => {
    const c = checkout();
    const t = updater(c, { smoke: false });
    t.u.merged(boros(c.repo));
    expect(await t.u.maybeUpdate()).toBe("failed");
    expect(git(c.repo, "rev-parse", "HEAD")).toBe(c.from);
    expect(t.restarts()).toBe(0);
    expect(t.notes.at(-1)).toContain("does not load");
    t.u.merged(boros(c.repo));
    expect(await t.u.maybeUpdate()).toBe("current");
    expect(git(c.repo, "rev-parse", "HEAD")).toBe(c.from);
  });

  it("refuses a checkout with local changes", async () => {
    const c = checkout();
    writeFileSync(join(c.repo, "a.txt"), "mine\n");
    const t = updater(c);
    t.u.merged(boros(c.repo));
    expect(await t.u.maybeUpdate()).toBe("failed");
    expect(t.notes.at(-1)).toContain("local changes");
  });

  it("rolls back when the new version keeps failing at boot", () => {
    const c = checkout();
    git(c.repo, "pull", "-q", "--ff-only");
    writeFileSync(join(c.home, DEPLOY_FILE), JSON.stringify({ from: c.from, to: c.to, at: "", attempts: 0 }));
    const log: string[] = [];
    for (let i = 0; i < MAX_BOOT_ATTEMPTS; i++)
      expect(deployGuard(c.home, c.repo, (m) => log.push(m))).toBe(false);
    expect(git(c.repo, "rev-parse", "HEAD")).toBe(c.to);
    expect(deployGuard(c.home, c.repo, (m) => log.push(m))).toBe(true);
    expect(git(c.repo, "rev-parse", "HEAD")).toBe(c.from);
    expect(JSON.parse(readFileSync(join(c.home, DEPLOY_FILE), "utf8")).rolledBack).toBe(true);
    // The old version boots normally afterwards.
    expect(deployGuard(c.home, c.repo, () => {})).toBe(false);
    expect(existsSync(join(c.home, DEPLOY_FILE))).toBe(true);
  });

  it("restarts when something else moved its checkout (a git pull, a merge with gh)", async () => {
    const c = checkout();
    const t = updater(c);
    expect(await t.u.maybeUpdate()).toBe("idle");
    git(c.repo, "pull", "-q", "--ff-only");
    expect(await t.u.maybeUpdate()).toBe("restarting");
    expect(JSON.parse(readFileSync(join(c.home, DEPLOY_FILE), "utf8"))).toMatchObject({
      from: c.from,
      to: c.to,
    });
  });

  it("still restarts after a merge when the checkout was already pulled", async () => {
    const c = checkout();
    const t = updater(c);
    await t.u.maybeUpdate();
    git(c.repo, "pull", "-q", "--ff-only");
    t.u.merged(boros(c.repo));
    expect(await t.u.maybeUpdate()).toBe("restarting");
  });

  it("ignores work on another branch", async () => {
    const c = checkout();
    const t = updater(c);
    await t.u.maybeUpdate();
    git(c.repo, "switch", "-q", "-c", "feature");
    git(c.repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "wip");
    expect(await t.u.maybeUpdate()).toBe("idle");
    expect(t.restarts()).toBe(0);
  });

  it("leaves a checkout moved by someone else alone when it does not load, and does not retry", async () => {
    const c = checkout();
    const t = updater(c, { smoke: false });
    await t.u.maybeUpdate();
    git(c.repo, "pull", "-q", "--ff-only");
    expect(await t.u.maybeUpdate()).toBe("failed");
    expect(git(c.repo, "rev-parse", "HEAD")).toBe(c.to);
    expect(t.notes.at(-1)).toContain(`boros keeps running ${c.from.slice(0, 7)}`);
    expect(await t.u.maybeUpdate()).toBe("idle");
    expect(t.restarts()).toBe(0);
  });

  it("builds the UI before restarting, so the browser gets the new screens", async () => {
    const c = checkout();
    const t = updater(c);
    t.u.merged(boros(c.repo));
    expect(await t.u.maybeUpdate()).toBe("restarting");
    expect(t.steps).toEqual(["build", "restart"]);
  });

  it("does not restart when the UI does not build, and goes back to the old commit", async () => {
    const c = checkout();
    const t = updater(c, { build: false });
    t.u.merged(boros(c.repo));
    expect(await t.u.maybeUpdate()).toBe("failed");
    expect(t.restarts()).toBe(0);
    expect(git(c.repo, "rev-parse", "HEAD")).toBe(c.from);
    expect(t.notes.at(-1)).toContain("the UI does not build");
  });

  /** One more commit on origin's main, as a merge elsewhere would add. */
  function pushAnother(c: ReturnType<typeof checkout>): string {
    writeFileSync(join(c.seed, "a.txt"), `${Date.now()}\n`);
    git(c.seed, "commit", "-qam", "another");
    git(c.seed, "push", "-q", "origin", "main");
    return git(c.seed, "rev-parse", "HEAD");
  }
  const stuck = (notes: string[]) => notes.filter((n) => n.includes("cannot update itself"));

  it("tells the user once per new commit while its checkout is off main", async () => {
    const c = checkout();
    const t = updater(c);
    await t.u.maybeUpdate();
    git(c.repo, "switch", "-q", "-c", "feature");
    expect(await t.u.maybeUpdate()).toBe("idle");
    expect(stuck(t.notes)).toHaveLength(1);
    expect(stuck(t.notes)[0]).toContain("on branch feature");
    expect(stuck(t.notes)[0]).toContain(c.to.slice(0, 7));
    // Every tick checks; the same commit is not announced again.
    await t.u.maybeUpdate();
    await t.u.maybeUpdate();
    expect(stuck(t.notes)).toHaveLength(1);
    const next = pushAnother(c);
    await t.u.maybeUpdate();
    expect(stuck(t.notes)).toHaveLength(2);
    expect(stuck(t.notes)[1]).toContain(next.slice(0, 7));
    expect(t.restarts()).toBe(0);
  });

  it("tells the user when local changes keep it from updating", async () => {
    const c = checkout();
    const t = updater(c);
    await t.u.maybeUpdate();
    writeFileSync(join(c.repo, "a.txt"), "mine\n");
    await t.u.maybeUpdate();
    expect(stuck(t.notes)).toHaveLength(1);
    expect(stuck(t.notes)[0]).toContain("has local changes");
  });

  it("says nothing while it runs the latest main", async () => {
    const c = checkout();
    git(c.repo, "pull", "-q", "--ff-only");
    const t = updater(c);
    await t.u.maybeUpdate();
    git(c.repo, "switch", "-q", "-c", "feature");
    await t.u.maybeUpdate();
    expect(stuck(t.notes)).toEqual([]);
  });
});

describe("batched self-updates (FIX-75)", () => {
  const MINUTE = 60_000;

  /** An updater with a 45-minute batch window and a 30-minute drain, whose work, turns and clock the test drives. */
  function batching(c: ReturnType<typeof checkout>) {
    const s = {
      busy: false,
      unsafe: false,
      turning: true,
      now: 0,
      checkpoints: 0,
      restarts: 0,
      parked: [] as Array<number | null>,
    };
    const u = new Updater({
      repoDir: c.repo,
      home: c.home,
      busy: () => s.busy,
      unsafe: () => s.unsafe,
      turning: () => s.turning,
      parkTurns: (maxMs) => {
        s.parked.push(maxMs);
      },
      checkpoint: async () => {
        s.checkpoints++;
      },
      batchMs: () => 45 * MINUTE,
      drainMs: () => 30 * MINUTE,
      now: () => s.now,
      notify: () => {},
      kvGet: () => null,
      kvSet: () => {},
      restart: () => {
        s.restarts++;
      },
      smoke: async () => ({ ok: true, output: "" }),
      install: async () => ({ ok: true, output: "" }),
      build: async () => ({ ok: true, output: "" }),
      checkEveryMs: Number.POSITIVE_INFINITY,
      fetchEveryMs: 0,
      settleEveryMs: 0,
    });
    return { u, s };
  }

  /** Push one more commit to origin's main, changing `file`. */
  function push(c: ReturnType<typeof checkout>, file = "a.txt") {
    mkdirSync(join(c.seed, file, ".."), { recursive: true });
    writeFileSync(join(c.seed, file), `${Date.now()}-${Math.random()}\n`);
    git(c.seed, "add", "-A");
    git(c.seed, "commit", "-qm", `change ${file}`);
    git(c.seed, "push", "-q", "origin", "main");
  }

  it("collects merges every few minutes and restarts once, when the window closes; work keeps starting meanwhile", async () => {
    const c = checkout();
    const { u, s } = batching(c);
    s.now = 1_000;
    await u.maybeUpdate();
    for (let i = 0; i < 8; i++) {
      u.merged(boros(c.repo));
      expect(await u.maybeUpdate()).toBe("batched");
      expect(u.holding()).toBe(false);
      s.now += 5 * MINUTE;
    }
    expect(u.batch()).toEqual({ since: 1_000, applyAt: 1_000 + 45 * MINUTE, merges: 8 });
    expect(s.restarts).toBe(0);

    s.now = 1_000 + 45 * MINUTE;
    expect(u.holding()).toBe(true);
    expect(await u.maybeUpdate()).toBe("restarting");
    expect(s.restarts).toBe(1);
    expect(git(c.repo, "rev-parse", "HEAD")).toBe(c.to);
  });

  it("applies a critical fix at the next safe point without waiting for the window", async () => {
    const c = checkout();
    const { u, s } = batching(c);
    await u.maybeUpdate();
    u.merged(boros(c.repo));
    expect(await u.maybeUpdate()).toBe("batched");
    u.merged(boros(c.repo), "FIX-9 is a critical fix");
    expect(u.urgency()).toBe("FIX-9 is a critical fix");
    expect(u.holding()).toBe(true);
    s.busy = true;
    expect(await u.maybeUpdate()).toBe("waiting");
    s.busy = false;
    expect(await u.maybeUpdate()).toBe("restarting");
    expect(s.now).toBe(0);
  });

  for (const file of ["apps/heart/src/update/updater.ts", "apps/heart/src/pipeline/recovery.ts"])
    it(`applies a change to ${file} without waiting for the window`, async () => {
      const c = checkout();
      const { u, s } = batching(c);
      await u.maybeUpdate();
      push(c, file);
      u.merged(boros(c.repo));
      expect(await u.maybeUpdate()).toBe("restarting");
      expect(u.urgency()).toBeNull();
      expect(s.restarts).toBe(1);
    });

  it("waits for the window when the change touches neither the update nor the recovery code", async () => {
    const c = checkout();
    const { u } = batching(c);
    await u.maybeUpdate();
    push(c, "apps/heart/src/pipeline/runner.ts");
    u.merged(boros(c.repo));
    expect(await u.maybeUpdate()).toBe("batched");
    expect(u.urgency()).toBeNull();
  });

  it("never waits for running cards to finish: with no turn under way it checkpoints them at once (HEART-118)", async () => {
    const c = checkout();
    const { u, s } = batching(c);
    await u.maybeUpdate();
    u.merged(boros(c.repo), "a rescue was merged");
    s.busy = true;
    s.turning = false;
    expect(await u.maybeUpdate()).toBe("restarting");
    expect(s.checkpoints).toBe(1);
  });

  it("waits for the turns under way with new turns parked, and checkpoints at the deadline (HEART-118)", async () => {
    const c = checkout();
    const { u, s } = batching(c);
    await u.maybeUpdate();
    u.merged(boros(c.repo), "a rescue was merged");
    s.busy = true;
    expect(await u.maybeUpdate()).toBe("waiting");
    expect(u.drain()).toEqual({ since: 0, deadline: 30 * MINUTE });
    // No new turn starts while it waits, for at most the drain plus a margin.
    expect(s.parked[0]).toBeGreaterThanOrEqual(30 * MINUTE);
    s.now = 10 * MINUTE;
    expect(await u.maybeUpdate()).toBe("waiting");
    expect(s.checkpoints).toBe(0);
    s.now = 30 * MINUTE;
    expect(await u.maybeUpdate()).toBe("restarting");
    expect(s.checkpoints).toBe(1);
    expect(s.parked).not.toContain(null);
  });

  it("restarts as soon as the last turn under way ends, without waiting for the deadline (HEART-118)", async () => {
    const c = checkout();
    const { u, s } = batching(c);
    await u.maybeUpdate();
    u.merged(boros(c.repo), "a rescue was merged");
    s.busy = true;
    expect(await u.maybeUpdate()).toBe("waiting");
    s.now = MINUTE;
    s.turning = false;
    expect(await u.maybeUpdate()).toBe("restarting");
    expect(s.checkpoints).toBe(1);
  });

  it("lets turns start again when the update does not restart after all (HEART-118)", async () => {
    const c = checkout();
    const { u, s } = batching(c);
    await u.maybeUpdate();
    u.merged(boros(c.repo), "a rescue was merged");
    s.busy = true;
    expect(await u.maybeUpdate()).toBe("waiting");
    s.turning = false;
    git(c.repo, "switch", "-q", "-c", "feature");
    expect(await u.maybeUpdate()).not.toBe("restarting");
    expect(s.restarts).toBe(0);
    expect(s.parked.at(-1)).toBeNull();
  });

  it("lets turns go on while it waits for work a restart cannot checkpoint (HEART-118)", async () => {
    const c = checkout();
    const { u, s } = batching(c);
    await u.maybeUpdate();
    u.merged(boros(c.repo), "a rescue was merged");
    s.busy = true;
    s.unsafe = true;
    expect(await u.maybeUpdate()).toBe("waiting");
    expect(s.parked).toEqual([null]);
  });

  it("never checkpoints a card in review or merging, even past the deadline", async () => {
    const c = checkout();
    const { u, s } = batching(c);
    await u.maybeUpdate();
    u.merged(boros(c.repo), "a rescue was merged");
    s.busy = true;
    s.unsafe = true;
    s.turning = false;
    expect(await u.maybeUpdate()).toBe("waiting");
    s.now = 60 * MINUTE;
    expect(await u.maybeUpdate()).toBe("waiting");
    s.unsafe = false;
    s.busy = false;
    expect(await u.maybeUpdate()).toBe("restarting");
    expect(s.checkpoints).toBe(0);
  });
});

describe("the state database backup before an update (HEART-180)", () => {
  /** A WAL state database in `home`, kept open like the heart keeps it, with `rows` rows. */
  function stateDb(home: string, rows: number): DatabaseSync {
    const db = new DatabaseSync(join(home, "state.db"));
    db.exec("PRAGMA journal_mode = WAL; CREATE TABLE cards (id TEXT PRIMARY KEY)");
    const insert = db.prepare("INSERT INTO cards (id) VALUES (?)");
    for (let i = 0; i < rows; i++) insert.run(`APP-${i}`);
    return db;
  }
  const backups = (home: string) => readdirSync(join(home, BACKUPS_DIR)).sort();
  const count = (file: string) => {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      return (db.prepare("SELECT count(*) AS n FROM cards").get() as { n: number }).n;
    } finally {
      db.close();
    }
  };

  it("writes a consistent backup of the state database to the backups folder before restarting onto the update", async () => {
    const c = checkout();
    const db = stateDb(c.home, 5);
    try {
      const t = updater(c);
      t.u.merged(boros(c.repo));
      expect(await t.u.maybeUpdate()).toBe("restarting");
      const files = backups(c.home);
      expect(files).toHaveLength(1);
      expect(files[0]).toMatch(/^state\.pre-update\.\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.db$/);
      // Rows still in the WAL of the open connection are in the copy.
      expect(count(join(c.home, BACKUPS_DIR, files[0] as string))).toBe(5);
      expect(t.notes.filter((n) => n.includes("backup"))).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("keeps the last 3 pre-update backups and leaves the daily ones alone", () => {
    const home = tempDir("backup");
    const db = stateDb(home, 1);
    try {
      mkdirSync(join(home, BACKUPS_DIR));
      const daily = "state.daily.2026-01-01T00-00-00-000Z.db";
      writeFileSync(join(home, BACKUPS_DIR, daily), "");
      const made = [1, 2, 3, 4, 5].map((h) =>
        backupBeforeUpdate({ home, now: new Date(Date.UTC(2026, 11, 12, h)) }),
      );
      expect(backups(home)).toEqual(
        [daily, ...made.slice(2).map((f) => (f as string).split("/").pop() as string)].sort(),
      );
    } finally {
      db.close();
    }
  });

  it("does not back up when there is no state database yet", () => {
    const home = tempDir("backup");
    expect(backupBeforeUpdate({ home, now: new Date() })).toBeNull();
    expect(existsSync(join(home, BACKUPS_DIR))).toBe(false);
  });

  it("still updates when the backup fails, and says so", async () => {
    const c = checkout();
    writeFileSync(join(c.home, "state.db"), "not a database");
    const t = updater(c);
    t.u.merged(boros(c.repo));
    expect(await t.u.maybeUpdate()).toBe("restarting");
    expect(t.restarts()).toBe(1);
    expect(t.notes.some((n) => n.startsWith("boros updates without a fresh backup: cannot back up"))).toBe(
      true,
    );
    expect(readdirSync(join(c.home, BACKUPS_DIR))).toEqual([]);
  });
});

describe("keepEnding", () => {
  it("keeps a short note whole", () => {
    expect(keepEnding("tries again in an hour.", 300)).toBe("tries again in an hour.");
  });

  it("drops the middle of a long note, never its conclusion", () => {
    const path = `/var/folders/${"x".repeat(300)}/home/release`;
    const note = keepEnding(
      `it cannot prepare ${path}: ${path} exists and is not a git checkout. It keeps running from main and tries again in an hour.`,
      300,
    );
    expect(note).toHaveLength(300);
    expect(note.startsWith("it cannot prepare /var/folders/")).toBe(true);
    expect(note).toContain("…");
    expect(
      note.endsWith(
        "exists and is not a git checkout. It keeps running from main and tries again in an hour.",
      ),
    ).toBe(true);
  });
});

describe("a review that outlives the drain deadline (FIX-160)", () => {
  const MINUTE = 60_000;

  /** A due update, a card in review and other running work; the test drives the clock and the reviews. */
  function reviewing(c: ReturnType<typeof checkout>, replaces: boolean) {
    const s = { now: 0, reviews: ["boros/BOR-1"], running: false, checkpoints: 0, restarts: 0 };
    const notes: string[] = [];
    const u = new Updater({
      repoDir: c.repo,
      home: c.home,
      busy: () => s.running || s.reviews.length > 0,
      unsafe: () => s.reviews.length > 0,
      blockers: () => s.reviews,
      checkpoint: async () => {
        s.checkpoints++;
      },
      replacesSupervisor: async () => replaces,
      drainMs: () => 30 * MINUTE,
      now: () => s.now,
      notify: (_e, title, body) => notes.push(`${title}: ${body}`),
      kvGet: () => null,
      kvSet: () => {},
      restart: () => {
        s.restarts++;
      },
      smoke: async () => ({ ok: true, output: "" }),
      install: async () => ({ ok: true, output: "" }),
      build: async () => ({ ok: true, output: "" }),
      checkEveryMs: Number.POSITIVE_INFINITY,
    });
    // These pin the window below the limit of FIX-256, which has its own tests.
    u.limitWait(1_000_000 * MINUTE);
    u.merged(boros(c.repo), "FIX-9 is a critical fix");
    return { u, s, notes };
  }

  for (const replaces of [false, true]) {
    const kind = replaces ? "supervisor-replacing" : "heart-only";
    it(`stops holding at the deadline, then applies a ${kind} update when the review ends`, async () => {
      const t = reviewing(checkout(), replaces);
      expect(await t.u.maybeUpdate()).toBe("waiting");
      t.s.now = 30 * MINUTE - 1;
      expect(t.u.holding()).toBe(true);
      t.s.now = 30 * MINUTE;
      expect(t.u.holding()).toBe(false);
      expect(t.u.drain()).toBeNull();
      expect(await t.u.maybeUpdate()).toBe("waiting");
      expect(t.u.isPending()).toBe(true);
      expect(t.u.holding()).toBe(false);

      // A card started meanwhile still runs when the review ends.
      t.s.running = true;
      t.s.reviews = [];
      t.s.now = 45 * MINUTE;
      expect(await t.u.maybeUpdate()).toBe("restarting");
      expect(t.s.checkpoints).toBe(replaces ? 1 : 0);
      expect(t.notes.at(-1)).toContain("It waited 45 min for boros/BOR-1.");
    });
  }

  it("holds again for one window when another card reached review meanwhile", async () => {
    const t = reviewing(checkout(), false);
    await t.u.maybeUpdate();
    t.s.now = 30 * MINUTE;
    expect(t.u.holding()).toBe(false);

    t.s.reviews = ["boros/BOR-1", "boros/BOR-2"];
    expect(t.u.holding()).toBe(false);
    t.s.reviews = ["boros/BOR-2"];
    t.s.now = 40 * MINUTE;
    expect(t.u.holding()).toBe(true);
    // The next ticks reach the update, as they do in the heart.
    expect(await t.u.maybeUpdate()).toBe("waiting");
    t.s.now = 70 * MINUTE - 1;
    expect(t.u.holding()).toBe(true);
    t.s.now = 70 * MINUTE;
    expect(t.u.holding()).toBe(false);

    t.s.reviews = [];
    expect(await t.u.maybeUpdate()).toBe("restarting");
    expect(t.notes.at(-1)).toContain("It waited 70 min for boros/BOR-1, boros/BOR-2.");
  });

  it("says nothing about waiting when the review ends before the deadline", async () => {
    const t = reviewing(checkout(), false);
    await t.u.maybeUpdate();
    t.s.reviews = [];
    expect(await t.u.maybeUpdate()).toBe("restarting");
    expect(t.notes.at(-1)).not.toContain("It waited");
  });
});

describe("a pending update while cards keep entering review (FIX-256)", () => {
  const MINUTE = 60_000;

  /** Every new card that starts reaches review 20 minutes later and stays there 25 minutes; the clock is injected. */
  function churning(c: ReturnType<typeof checkout>) {
    const s = {
      now: 0,
      reviews: [] as Array<{ id: string; from: number; to: number }>,
      restarts: 0,
      gate: [] as Array<number | null>,
    };
    let next = 0;
    const live = () => s.reviews.filter((r) => r.from <= s.now && s.now < r.to);
    const u = new Updater({
      repoDir: c.repo,
      home: c.home,
      busy: () => live().length > 0,
      unsafe: () => live().length > 0,
      blockers: () => live().map((r) => r.id),
      parkTurns: (maxMs) => s.gate.push(maxMs),
      checkpoint: async () => {},
      replacesSupervisor: async () => false,
      drainMs: () => 10 * MINUTE,
      now: () => s.now,
      notify: () => {},
      kvGet: () => null,
      kvSet: () => {},
      restart: () => {
        s.restarts++;
      },
      smoke: async () => ({ ok: true, output: "" }),
      install: async () => ({ ok: true, output: "" }),
      build: async () => ({ ok: true, output: "" }),
      checkEveryMs: Number.POSITIVE_INFINITY,
    });
    u.merged(boros(c.repo), "FIX-9 is a critical fix");
    /** One tick: the heart starts a card while the update does not hold, and the update gets its look. */
    const tick = async () => {
      if (!u.holding()) {
        s.reviews.push({ id: `boros/BOR-${next++}`, from: s.now + 20 * MINUTE, to: s.now + 45 * MINUTE });
      }
      return u.maybeUpdate();
    };
    return { u, s, tick };
  }

  it("applies a due update within scheduler.updateMaxWaitMinutes although a card is always in review", async () => {
    const t = churning(checkout());
    t.u.limitWait(60 * MINUTE);
    let outcome = "";
    for (; t.s.now <= 120 * MINUTE && !t.s.restarts; t.s.now += 5 * MINUTE) outcome = await t.tick();
    expect(outcome).toBe("restarting");
    // The last card started before the limit has left review at most 45 minutes after it.
    expect(t.s.now - 5 * MINUTE).toBeLessThanOrEqual(60 * MINUTE + 45 * MINUTE);
  });

  it("holds new cards past the limit and keeps the turn gate closed, so no review round starts", async () => {
    const t = churning(checkout());
    t.u.limitWait(60 * MINUTE);
    t.s.reviews.push({ id: "boros/BOR-X", from: 0, to: 1000 * MINUTE });
    await t.tick();
    t.s.now = 30 * MINUTE;
    expect(t.u.holding()).toBe(false);
    await t.u.maybeUpdate();
    t.s.gate.length = 0;
    t.s.now = 60 * MINUTE;
    expect(t.u.holding()).toBe(true);
    expect(await t.u.maybeUpdate()).toBe("waiting");
    expect(t.s.gate.at(-1)).toBeGreaterThan(0);
  });

  it("waits no longer than the drain deadline when the limit is shorter", async () => {
    const t = churning(checkout());
    t.u.limitWait(1 * MINUTE);
    t.s.reviews.push({ id: "boros/BOR-X", from: 0, to: 1000 * MINUTE });
    await t.tick();
    t.s.now = 10 * MINUTE - 1;
    expect(t.u.holding()).toBe(true);
    t.s.now = 10 * MINUTE;
    expect(t.u.holding()).toBe(true);
  });
});

describe("a due update the tick never reaches (FIX-119)", () => {
  const MINUTE = 60_000;

  /** A due update whose `maybeUpdate` the test may never call, as when every tick fails before it. */
  function stalled(c: ReturnType<typeof checkout>, drainMinutes = 30) {
    const s = { now: 0, offline: false };
    const notes: Array<{ event: string; title: string; body: string }> = [];
    const u = new Updater({
      repoDir: c.repo,
      home: c.home,
      busy: () => true,
      drainMs: () => drainMinutes * MINUTE,
      now: () => s.now,
      notify: (event, title, body) => notes.push({ event, title, body }),
      kvGet: () => null,
      kvSet: () => {},
      restart: () => {},
      smoke: async () => ({ ok: true, output: "" }),
      install: async () => ({ ok: true, output: "" }),
      build: async () => ({ ok: true, output: "" }),
      checkEveryMs: Number.POSITIVE_INFINITY,
    });
    u.watchConnection(() => s.offline);
    u.merged(boros(c.repo), "FIX-9 is a critical fix");
    return { u, s, notes };
  }

  it("stops holding new work after the drain deadline and reports why, once", () => {
    const t = stalled(checkout());
    expect(t.u.holding()).toBe(true);
    t.s.now = 30 * MINUTE - 1;
    expect(t.u.holding()).toBe(true);
    expect(t.notes).toEqual([]);

    t.s.now = 30 * MINUTE;
    expect(t.u.holding()).toBe(false);
    expect(t.u.holding()).toBe(false);
    expect(t.notes).toHaveLength(1);
    expect(t.notes[0]?.event).toBe("heart.problem");
    expect(t.notes[0]?.body).toContain("FIX-9 is a critical fix");
    expect(t.notes[0]?.body).toContain("no scheduling tick");
  });

  it("holds again once the tick reaches the update", async () => {
    const t = stalled(checkout());
    t.u.holding();
    t.s.now = 30 * MINUTE;
    expect(t.u.holding()).toBe(false);
    // A card in the way: the update waits, as it did before.
    expect(await t.u.maybeUpdate()).toBe("waiting");
    expect(t.u.holding()).toBe(true);
  });

  it("does not count the time spent offline, when the tick skips the update on purpose", () => {
    const t = stalled(checkout());
    t.u.holding();
    t.s.offline = true;
    t.s.now = 10 * MINUTE;
    t.u.drain();
    t.s.offline = false;
    t.s.now = 120 * MINUTE;
    expect(t.u.holding()).toBe(true);
    expect(t.notes).toEqual([]);
  });

  it("gives the tick a minute even with no drain time", () => {
    const t = stalled(checkout(), 0);
    expect(t.u.holding()).toBe(true);
    t.s.now = MINUTE - 1;
    expect(t.u.holding()).toBe(true);
    t.s.now = MINUTE;
    expect(t.u.holding()).toBe(false);
  });

  it("names a release step running too long (FIX-246)", () => {
    const t = stalled(checkout());
    t.u.watchReleases(() => 'Release step "merging release pull request #7" runs for 25 min.');
    t.u.holding();
    t.s.now = 30 * MINUTE;
    expect(t.u.holding()).toBe(false);
    expect(t.notes).toHaveLength(1);
    expect(t.notes[0]?.title).toBe("boros's update is stuck");
    expect(t.notes[0]?.body.slice(0, 300)).toContain(
      'Release step "merging release pull request #7" runs for 25 min.',
    );
  });
});

describe("an update step's result", () => {
  it("says a step that timed out before printing anything timed out", () => {
    expect(stepResult({ exitCode: undefined, signal: "SIGTERM", timedOut: true, all: "" }, 120_000)).toEqual({
      ok: false,
      output: "(timed out after 120 s)",
    });
  });

  it("names the signal that killed a step", () => {
    expect(stepResult({ exitCode: undefined, signal: "SIGKILL", all: "" }).output).toBe(
      "(killed by SIGKILL)",
    );
  });

  it("keeps a failed step's output and adds its exit code", () => {
    expect(stepResult({ exitCode: 1, all: "Cannot find module\n" }).output).toBe(
      "Cannot find module (exit code 1)",
    );
  });

  it("says why a step that never started did not start", () => {
    expect(stepResult({ shortMessage: "spawn pnpm ENOENT" }).output).toBe(
      "(it did not start: spawn pnpm ENOENT)",
    );
  });

  it("passes a step that exited with code 0", () => {
    expect(stepResult({ exitCode: 0, all: "smoke ok\n" })).toEqual({ ok: true, output: "smoke ok" });
  });
});

describe("the dependency install of an update", () => {
  it("never waits for a confirmation it cannot get without a terminal", async () => {
    // A pnpm that, like the real one, aborts without a TTY when it must remove node_modules and nothing allowed it.
    const bin = tempDir("pnpm-bin");
    writeFileSync(
      join(bin, "pnpm"),
      `#!/bin/sh
case "$*" in
  *--config.confirm-modules-purge=false*) echo "Done"; exit 0 ;;
  *) echo "ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY"; exit 1 ;;
esac
`,
    );
    chmodSync(join(bin, "pnpm"), 0o755);
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path}`;
    try {
      expect(await pnpmInstall(tempDir("checkout"))).toEqual({ ok: true, output: "Done" });
    } finally {
      process.env.PATH = path;
    }
  });
});

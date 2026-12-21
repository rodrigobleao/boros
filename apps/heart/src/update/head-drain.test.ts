import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { Updater } from "./updater";

const MINUTE = 60_000;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();

/** A boros checkout cloned from a bare origin, with one new commit on origin waiting to be pulled. */
function checkout() {
  const root = tempDir("head-drain");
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
  writeFileSync(join(seed, "a.txt"), "2\n");
  git(seed, "commit", "-qam", "two");
  git(seed, "push", "-q", "origin", "main");
  const home = join(root, "home");
  mkdirSync(home);
  return { repo, home };
}

/**
 * An updater whose update ends the Head sessions (no supervisor: every update replaces it), with a Head turn, the
 * hold on Head turns and the clock driven by the test.
 */
function heads(opts: { replaces?: boolean; smoke?: boolean } = {}) {
  const c = checkout();
  const s = { headTurning: true, held: [] as boolean[], now: 0, restarts: 0, busy: false, unsafe: false };
  const u = new Updater({
    repoDir: c.repo,
    home: c.home,
    busy: () => s.busy,
    unsafe: () => s.unsafe,
    turning: () => false,
    headTurning: () => s.headTurning,
    holdHeads: (held) => {
      s.held.push(held);
    },
    headWaitMs: () => 5 * MINUTE,
    replacesSupervisor: async () => opts.replaces ?? true,
    now: () => s.now,
    notify: () => {},
    kvGet: () => null,
    kvSet: () => {},
    restart: () => {
      s.restarts++;
    },
    smoke: async () => ({ ok: opts.smoke ?? true, output: "boom" }),
    install: async () => ({ ok: true, output: "" }),
    build: async () => ({ ok: true, output: "" }),
    checkEveryMs: 0,
    fetchEveryMs: 0,
    settleEveryMs: 0,
  });
  return {
    u,
    s,
    /** A merge into boros became due (its first look done first, as the heart's first tick does). */
    due: async () => {
      expect(await u.maybeUpdate()).toBe("idle");
      u.merged({
        slug: "boros",
        name: "boros",
        repos: [{ name: "boros", path: c.repo, github: "me/boros" }],
      });
    },
  };
}

describe("an update that ends Head sessions waits for the Head turn under way (boros#1717)", () => {
  it("holds new Head turns and waits for the turn under way, then restarts once it ends", async () => {
    const { u, s, due } = heads();
    await due();
    expect(await u.maybeUpdate()).toBe("waiting");
    expect(s.held).toEqual([true]);
    expect(u.holdingHeads()).toBe(true);
    expect(s.restarts).toBe(0);
    s.now += MINUTE;
    expect(await u.maybeUpdate()).toBe("waiting");
    s.headTurning = false;
    expect(await u.maybeUpdate()).toBe("restarting");
    expect(s.restarts).toBe(1);
    // Restarting: the hold is never released in this process, so no Head turn starts before the restart.
    expect(s.held).toEqual([true]);
  });

  it("waits at most updateHeadTurnMinutes for the turn, then restarts with the turn to be taken up again", async () => {
    const { u, s, due } = heads();
    await due();
    expect(await u.maybeUpdate()).toBe("waiting");
    s.now += 5 * MINUTE;
    expect(await u.maybeUpdate()).toBe("restarting");
    expect(s.restarts).toBe(1);
  });

  it("restarts at once without holding when no Head turn is under way", async () => {
    const { u, s, due } = heads();
    await due();
    s.headTurning = false;
    expect(await u.maybeUpdate()).toBe("restarting");
    expect(s.held).toEqual([true]);
  });

  it("never holds Head turns for an update that keeps the supervisor's sessions", async () => {
    const { u, s, due } = heads({ replaces: false });
    await due();
    expect(await u.maybeUpdate()).toBe("restarting");
    expect(s.held).toEqual([]);
  });

  it("lets Head turns start again when the update does not restart after all", async () => {
    const { u, s, due } = heads({ smoke: false });
    await due();
    expect(await u.maybeUpdate()).toBe("waiting");
    s.headTurning = false;
    expect(await u.maybeUpdate()).toBe("failed");
    expect(s.restarts).toBe(0);
    expect(s.held).toEqual([true, false]);
    expect(u.holdingHeads()).toBe(false);
  });

  it("never holds Head turns while it waits for work a restart cannot checkpoint", async () => {
    const { u, s, due } = heads();
    await due();
    s.busy = true;
    s.unsafe = true;
    expect(await u.maybeUpdate()).toBe("waiting");
    expect(s.held).toEqual([]);
  });
});

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { Updater } from "./updater";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();

/** A boros checkout cloned from a bare origin; `merge` adds a commit to origin's main, as a squash merge does. */
function checkout() {
  const root = tempDir("urgency");
  const origin = join(root, "origin.git");
  const seed = join(root, "seed");
  mkdirSync(seed);
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  git(seed, "init", "-q", "-b", "main");
  git(seed, "config", "user.name", "t");
  git(seed, "config", "user.email", "t@t");
  const merge = (file = "a.txt") => {
    mkdirSync(join(seed, file, ".."), { recursive: true });
    writeFileSync(join(seed, file), `${Math.random()}\n`);
    git(seed, "add", "-A");
    git(seed, "commit", "-qm", `change ${file}`);
    git(seed, "push", "-q", "origin", "main");
  };
  git(seed, "remote", "add", "origin", origin);
  merge();
  const repo = join(root, "boros");
  git(root, "clone", "-q", origin, repo);
  const home = join(root, "home");
  mkdirSync(home);
  return { repo, home, merge, head: () => git(repo, "rev-parse", "HEAD") };
}

const MINUTE = 60_000;

/** Hearts that share their stored state and checkout, one `boot()` each, with a 45-minute batch window. */
function hearts() {
  const c = checkout();
  const kv = new Map<string, string>();
  const s = { restarts: 0, smoke: true, busy: false };
  const boot = () =>
    new Updater({
      repoDir: c.repo,
      home: c.home,
      busy: () => s.busy,
      batchMs: () => 45 * MINUTE,
      now: () => 0,
      notify: () => {},
      kvGet: (k) => kv.get(k) ?? null,
      kvSet: (k, v) => kv.set(k, v),
      restart: () => {
        s.restarts++;
      },
      smoke: async () => ({ ok: s.smoke, output: "boom" }),
      install: async () => ({ ok: true, output: "" }),
      build: async () => ({ ok: true, output: "" }),
      checkEveryMs: Number.POSITIVE_INFINITY,
      fetchEveryMs: 0,
      settleEveryMs: 0,
    });
  const project = {
    slug: "boros",
    name: "boros",
    repos: [{ name: "boros", path: c.repo, github: "me/boros" }],
  };
  return { c, s, boot, project };
}

describe("an update's urgency across restarts (FIX-128)", { timeout: 30_000 }, () => {
  for (const reason of ["FIX-9 is a critical fix", "a rescue was merged"])
    it(`stays urgent after a restart when ${reason}`, async () => {
      const t = hearts();
      const old = t.boot();
      await old.maybeUpdate();
      t.c.merge();
      old.merged(t.project, reason);

      const next = t.boot();
      expect(await next.maybeUpdate()).toBe("restarting");
      expect(t.s.restarts).toBe(1);
    });

  it("keeps the reason while the restarted heart waits for a safe point", async () => {
    const t = hearts();
    const old = t.boot();
    await old.maybeUpdate();
    t.c.merge();
    old.merged(t.project, "FIX-9 is a critical fix");
    t.s.busy = true;
    expect(await old.maybeUpdate()).toBe("waiting");

    const next = t.boot();
    expect(await next.maybeUpdate()).toBe("waiting");
    expect(next.urgency()).toBe("FIX-9 is a critical fix");
    expect(next.holding()).toBe(true);
  });

  it("is cleared once the heart runs the urgent merge: a later merge waits for the window", async () => {
    const t = hearts();
    const old = t.boot();
    await old.maybeUpdate();
    t.c.merge();
    old.merged(t.project, "FIX-9 is a critical fix");
    expect(await old.maybeUpdate()).toBe("restarting");

    const next = t.boot();
    expect(await next.maybeUpdate()).toBe("idle");
    expect(next.urgency()).toBeNull();
    t.c.merge();
    next.merged(t.project);
    expect(await next.maybeUpdate()).toBe("batched");
    expect(next.urgency()).toBeNull();
  });

  it("does not retry a refused version after a restart, and applies the next merge at once", async () => {
    const t = hearts();
    const old = t.boot();
    await old.maybeUpdate();
    t.c.merge();
    old.merged(t.project, "FIX-9 is a critical fix");
    t.s.smoke = false;
    expect(await old.maybeUpdate()).toBe("failed");

    const next = t.boot();
    expect(await next.maybeUpdate()).toBe("idle");
    expect(next.holding()).toBe(false);
    t.s.smoke = true;
    t.c.merge();
    next.merged(t.project);
    expect(await next.maybeUpdate()).toBe("restarting");
  });

  it("keeps a change to the update code urgent after a restart", async () => {
    const t = hearts();
    const old = t.boot();
    await old.maybeUpdate();
    t.c.merge("apps/heart/src/update/updater.ts");
    old.merged(t.project);
    t.s.busy = true;
    expect(await old.maybeUpdate()).toBe("waiting");

    t.s.busy = false;
    const next = t.boot();
    expect(await next.maybeUpdate()).toBe("restarting");
  });

  it("treats an unreadable stored urgency as urgent", async () => {
    const t = hearts();
    const kv = new Map([["update.urgent", "{not json"]]);
    t.c.merge();
    const u = new Updater({
      repoDir: t.c.repo,
      home: t.c.home,
      busy: () => false,
      batchMs: () => 45 * MINUTE,
      notify: () => {},
      kvGet: (k) => kv.get(k) ?? null,
      kvSet: (k, v) => kv.set(k, v),
      restart: () => {},
      smoke: async () => ({ ok: true, output: "" }),
      install: async () => ({ ok: true, output: "" }),
      build: async () => ({ ok: true, output: "" }),
      checkEveryMs: Number.POSITIVE_INFINITY,
    });
    expect(await u.maybeUpdate()).toBe("restarting");
  });
});

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { prepareRelease } from "../update/release-checkout";
import { Updater } from "../update/updater";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();

/** boros's origin with releases v0.1.0 and v0.2.0, a development clone, and the state folder. */
function world() {
  const root = tempDir("update-now");
  const origin = join(root, "origin.git");
  const seed = join(root, "seed");
  mkdirSync(seed);
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  git(seed, "init", "-q", "-b", "main");
  git(seed, "config", "user.name", "t");
  git(seed, "config", "user.email", "t@t");
  git(seed, "remote", "add", "origin", origin);
  const commit = (text: string, tag?: string) => {
    writeFileSync(join(seed, "a.txt"), text);
    git(seed, "add", "-A");
    git(seed, "commit", "-qm", text.trim());
    if (tag) git(seed, "tag", tag);
    git(seed, "push", "-q", "--tags", "origin", "main");
    return git(seed, "rev-parse", "HEAD");
  };
  commit("1\n", "v0.1.0");
  const v2 = commit("2\n", "v0.2.0");
  const dev = join(root, "Dev/boros");
  git(root, "clone", "-q", origin, dev);
  const home = join(root, "home");
  mkdirSync(home);
  return { root, seed, dev, home, release: join(home, "release"), commit, v2 };
}

/** An updater on `repoDir` whose install, proof, build and restart are fakes; `batchMinutes` holds merges back. */
function updater(
  w: ReturnType<typeof world>,
  repoDir: string,
  o: { smoke?: boolean; batchMinutes?: number } = {},
) {
  const restarts: string[] = [];
  const notes: string[] = [];
  const kv = new Map<string, string>();
  const u = new Updater({
    repoDir,
    home: w.home,
    releaseDir: w.release,
    busy: () => false,
    notify: (_e, title, body) => notes.push(`${title}: ${body}`),
    kvGet: (k) => kv.get(k) ?? null,
    kvSet: (k, v) => kv.set(k, v),
    restart: () => restarts.push("restart"),
    smoke: async () => ({ ok: o.smoke ?? true, output: "SyntaxError: the new heart does not parse" }),
    install: async () => ({ ok: true, output: "" }),
    build: async () => ({ ok: true, output: "" }),
    batchMs: () => (o.batchMinutes ?? 0) * 60_000,
    // A look is due only every hour: updateNow looks at once all the same.
    checkEveryMs: 3_600_000,
    fetchEveryMs: 3_600_000,
  });
  return { u, restarts, notes };
}

describe("update_heart through the self-updater (HEART-157)", () => {
  it("moves the heart on the release checkout to the newest release, and restarts onto it", async () => {
    const w = world();
    const r = await prepareRelease({ source: w.dev, dir: w.release, tag: "v0.1.0" });
    if (!r.ok) throw new Error(r.why);
    const t = updater(w, w.release);
    const result = await t.u.updateNow();
    expect(result).toEqual({ outcome: "restarting", release: "v0.2.0", why: null });
    expect(git(w.release, "rev-parse", "HEAD")).toBe(w.v2);
    expect(t.restarts).toEqual(["restart"]);
  });

  it("says the newest release already runs, and restarts nothing", async () => {
    const w = world();
    const r = await prepareRelease({ source: w.dev, dir: w.release, tag: "v0.2.0" });
    if (!r.ok) throw new Error(r.why);
    const t = updater(w, w.release);
    const result = await t.u.updateNow();
    expect(result.outcome).toBe("current");
    expect(result.release).toBe("v0.2.0");
    expect(result.why).toContain("already runs the newest version");
    expect(t.restarts).toEqual([]);
  });

  it("says why when the newest release fails, and keeps the release it runs", async () => {
    const w = world();
    const r = await prepareRelease({ source: w.dev, dir: w.release, tag: "v0.1.0" });
    if (!r.ok) throw new Error(r.why);
    const before = git(w.release, "rev-parse", "HEAD");
    const t = updater(w, w.release, { smoke: false });
    const result = await t.u.updateNow();
    expect(result.outcome).toBe("failed");
    expect(result.release).toBe("v0.1.0");
    expect(result.why).toContain("does not load");
    expect(git(w.release, "rev-parse", "HEAD")).toBe(before);
    expect(t.restarts).toEqual([]);
  });

  it("applies a new commit of main at once on a heart without releases, skipping the batch window", async () => {
    const w = world();
    // No release checkout and no agent to move: a heart on main follows main.
    const t = updater(w, w.dev, { batchMinutes: 60 });
    const to = w.commit("3\n");
    const result = await t.u.updateNow();
    expect(result).toEqual({ outcome: "restarting", release: to.slice(0, 7), why: null });
    expect(git(w.dev, "rev-parse", "HEAD")).toBe(to);
    expect(t.restarts).toEqual(["restart"]);
  });
});

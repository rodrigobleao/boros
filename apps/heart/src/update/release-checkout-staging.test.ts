import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { blockedReleases, prepareRelease, RELEASE_STAGING_DIR } from "./release-checkout";
import { RELEASE_TRIES, Updater } from "./updater";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();

/** boros's origin with release v0.2.0, the heart's release checkout at it and the state folder. */
async function world() {
  const root = tempDir("staging");
  const origin = join(root, "origin.git");
  const seed = join(root, "seed");
  mkdirSync(seed);
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  git(seed, "init", "-q", "-b", "main");
  git(seed, "config", "user.name", "t");
  git(seed, "config", "user.email", "t@t");
  git(seed, "remote", "add", "origin", origin);
  const commit = (file: string, text: string, tag: string) => {
    writeFileSync(join(seed, file), text);
    git(seed, "add", "-A");
    git(seed, "commit", "-qm", `${file} ${text.trim()}`);
    git(seed, "tag", tag);
    git(seed, "push", "-q", "--tags", "origin", "main");
    return git(seed, "rev-parse", "HEAD");
  };
  commit("package.json", "{}\n", "v0.1.0");
  const v2 = commit("a.txt", "2\n", "v0.2.0");
  const dev = join(root, "dev");
  git(root, "clone", "-q", origin, dev);
  const home = join(root, "home");
  mkdirSync(home);
  const release = join(home, "release");
  const r = await prepareRelease({ source: dev, dir: release, tag: "v0.2.0" });
  if (!r.ok) throw new Error(r.why);
  return { home, release, commit, v2, staging: join(home, RELEASE_STAGING_DIR) };
}

/** An updater on the release checkout whose fake build fails at `fails` (install or load) in every folder. */
function updater(w: Awaited<ReturnType<typeof world>>, fails: "install" | "smoke" | null, now: () => number) {
  const kv = new Map<string, string>();
  const steps: string[] = [];
  const u = new Updater({
    repoDir: w.release,
    home: w.home,
    releaseDir: w.release,
    relaunch: () => steps.push("relaunch"),
    relaunchGraceMs: 0,
    busy: () => false,
    notify: () => {},
    kvGet: (k) => kv.get(k) ?? null,
    kvSet: (k, v) => kv.set(k, v),
    restart: () => steps.push("restart"),
    install: async (dir) => {
      steps.push(`install ${dir}`);
      return { ok: fails !== "install", output: "ERR_PNPM_BROKEN" };
    },
    smoke: async (dir) => {
      steps.push(`smoke ${dir}`);
      return { ok: fails !== "smoke", output: "it does not load" };
    },
    build: async (dir) => {
      steps.push(`build ${dir}`);
      return { ok: true, output: "" };
    },
    checkEveryMs: 0,
    fetchEveryMs: 0,
    now,
  });
  return { u, kv, steps };
}

/** A release whose `fails` step fails in the staging checkout, tried until it is blocked: the running checkout stays. */
async function failingRelease(fails: "install" | "smoke"): Promise<void> {
  const w = await world();
  let now = 0;
  const t = updater(w, fails, () => now);
  expect(await t.u.maybeUpdate()).toBe("idle");
  w.commit("package.json", '{"x":1}\n', "v0.3.0");
  for (let i = 0; i < RELEASE_TRIES; i++) {
    expect(await t.u.maybeUpdate()).toBe("failed");
    now += 3_600_000;
  }
  expect(git(w.release, "rev-parse", "HEAD")).toBe(w.v2);
  expect(git(w.release, "status", "--porcelain")).toBe("");
  expect(t.steps.filter((s) => s.endsWith(w.release))).toEqual([]);
  expect(t.steps.some((s) => s.endsWith(w.staging))).toBe(true);
  expect(t.steps).not.toContain("restart");
  expect(blockedReleases(w.home)).toEqual(["v0.3.0"]);
  expect(t.u.blockedUpdate()).toMatchObject({ name: "v0.3.0", running: "v0.2.0" });
}

describe("a newer release is proven in the staging checkout (HEART-159)", () => {
  it("never touches the running release checkout when its install fails", () => failingRelease("install"));

  it("never touches the running release checkout when its load check fails", () => failingRelease("smoke"));

  it("moves the running checkout only after the release installed and loaded in the staging checkout", async () => {
    const w = await world();
    const t = updater(w, null, () => 0);
    expect(await t.u.maybeUpdate()).toBe("idle");
    const v3 = w.commit("package.json", '{"x":1}\n', "v0.3.0");
    expect(await t.u.maybeUpdate()).toBe("restarting");
    expect(git(w.release, "rev-parse", "HEAD")).toBe(v3);
    expect(t.steps).toEqual([
      `install ${w.staging}`,
      `smoke ${w.staging}`,
      `install ${w.release}`,
      `build ${w.release}`,
      "restart",
    ]);
  });
});

describe("the release lag (HEART-159)", () => {
  it("says since when the heart has run an older release than the newest, and keeps that time", async () => {
    const w = await world();
    let now = 1_000;
    const t = updater(w, "smoke", () => now);
    expect(await t.u.releaseLag()).toBeNull();
    w.commit("a.txt", "3\n", "v0.3.0");
    execFileSync("git", ["fetch", "-q", "--tags", "origin"], { cwd: w.release });
    expect(await t.u.releaseLag()).toEqual({ running: "v0.2.0", newest: "v0.3.0", since: 1_000 });
    now = 5_000;
    expect(await t.u.releaseLag()).toEqual({ running: "v0.2.0", newest: "v0.3.0", since: 1_000 });
  });
});

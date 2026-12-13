import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { adoptRelease } from "./adopt";
import { deployGuard, MAX_BOOT_ATTEMPTS } from "./deploy-guard";
import {
  blockedReleases,
  blockRelease,
  newestRelease,
  prepareRelease,
  RELEASE_STAGING_DIR,
} from "./release-checkout";
import { releaseStatus } from "./release-status";
import { type LaunchdService, pointPlistAt } from "./service";
import { DEPLOY_FILE, type DeployRecord, RELEASE_TRIES, Updater } from "./updater";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();

/**
 * boros's origin with releases v0.1.0 and v0.2.0, a development checkout on main (`dev`) and the state folder. `seed`
 * pushes new commits and tags to origin.
 */
function world() {
  const root = tempDir("release");
  const origin = join(root, "origin.git");
  const seed = join(root, "seed");
  mkdirSync(seed);
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  git(seed, "init", "-q", "-b", "main");
  git(seed, "config", "user.name", "t");
  git(seed, "config", "user.email", "t@t");
  git(seed, "remote", "add", "origin", origin);
  const commit = (file: string, text: string, tag?: string) => {
    writeFileSync(join(seed, file), text);
    git(seed, "add", "-A");
    git(seed, "commit", "-qm", `${file} ${text.trim()}`);
    if (tag) git(seed, "tag", tag);
    git(seed, "push", "-q", "--tags", "origin", "main");
    return git(seed, "rev-parse", "HEAD");
  };
  commit("package.json", "{}\n");
  const v1 = commit("a.txt", "1\n", "v0.1.0");
  const v2 = commit("a.txt", "2\n", "v0.2.0");
  const dev = join(root, "Dev/boros");
  git(root, "clone", "-q", origin, dev);
  const home = join(root, "home");
  mkdirSync(home);
  const release = join(home, "release");
  return { root, origin, seed, dev, home, release, commit, v1, v2 };
}

type World = ReturnType<typeof world>;

/** No release exists yet: the tags are gone from origin and every checkout. */
function untag(w: World) {
  git(w.seed, "push", "-q", "--delete", "origin", "v0.1.0", "v0.2.0");
  git(w.seed, "tag", "-d", "v0.1.0", "v0.2.0");
  git(w.dev, "tag", "-d", "v0.1.0", "v0.2.0");
}

/** The release checkout at `tag`, as boros install leaves it. */
async function releaseAt(w: World, tag: string) {
  const r = await prepareRelease({ source: w.dev, dir: w.release, tag });
  if (!r.ok) throw new Error(r.why);
  return r.commit;
}

/** The heart's launchd agent, as a file the test reads; the plist starts the heart from `repo`. */
function agent(w: World, repo: string): LaunchdService {
  const plist = join(w.root, "dev.boros.heart.plist");
  writeFileSync(
    plist,
    `<plist><dict><key>ProgramArguments</key><array><string>${repo}/apps/heart/node_modules/.bin/tsx</string><string>${repo}/apps/heart/src/boot.ts</string></array><key>WorkingDirectory</key><string>${repo}</string></dict></plist>`,
  );
  return { label: "dev.boros.heart", plist, domain: "gui/501" };
}

function updater(
  w: World,
  repoDir: string,
  opts: { smoke?: boolean; service?: LaunchdService; batchMs?: number; now?: () => number } = {},
) {
  const kv = new Map<string, string>();
  const notes: string[] = [];
  const steps: string[] = [];
  const u = new Updater({
    repoDir,
    home: w.home,
    releaseDir: w.release,
    ...(opts.service ? { service: opts.service } : {}),
    relaunch: () => steps.push("relaunch"),
    relaunchGraceMs: 0,
    busy: () => false,
    notify: (_e, title, body) => notes.push(`${title}: ${body}`),
    kvGet: (k) => kv.get(k) ?? null,
    kvSet: (k, v) => kv.set(k, v),
    restart: () => steps.push("restart"),
    smoke: async (dir) => {
      steps.push(`smoke ${dir}`);
      return { ok: opts.smoke ?? true, output: "it does not load" };
    },
    install: async (dir) => {
      steps.push(`install ${dir}`);
      return { ok: true, output: "" };
    },
    build: async (dir) => {
      steps.push(`build ${dir}`);
      return { ok: true, output: "" };
    },
    checkEveryMs: 0,
    fetchEveryMs: 0,
    ...(opts.now ? { now: opts.now } : {}),
    ...(opts.batchMs !== undefined ? { batchMs: () => opts.batchMs ?? 0 } : {}),
  });
  return { u, kv, notes, steps };
}

const boros = (path: string) => ({
  slug: "boros",
  name: "boros",
  repos: [{ name: "boros", path, github: "me/boros" }],
});

const deploy = (w: World): DeployRecord => JSON.parse(readFileSync(join(w.home, DEPLOY_FILE), "utf8"));

describe("release tags", () => {
  it("picks the newest tag in semver order, never a blocked one", () => {
    expect(newestRelease(["v0.9.0", "v0.10.0", "v0.2.0", "latest"], [])).toBe("v0.10.0");
    expect(newestRelease(["v0.9.0", "v0.10.0"], ["v0.10.0"])).toBe("v0.9.0");
    expect(newestRelease(["nightly"], [])).toBeNull();
  });

  it("remembers blocked tags in the state folder", () => {
    const home = tempDir("blocked");
    blockRelease(home, "v1.0.0");
    blockRelease(home, "v1.0.0");
    expect(blockedReleases(home)).toEqual(["v1.0.0"]);
  });

  it("points the heart's plist at the release checkout", () => {
    const plist =
      "<string>/Dev/boros/apps/heart/src/boot.ts</string><string>/Dev/boros</string><string>/Dev/borosx</string>";
    expect(pointPlistAt(plist, "/Dev/boros", "/h/release")).toBe(
      "<string>/h/release/apps/heart/src/boot.ts</string><string>/h/release</string><string>/Dev/borosx</string>",
    );
  });
});

describe("release checkout (ADR 0042)", { timeout: 60_000 }, () => {
  it("is a clone of the repository detached at the tag, whose origin is the real origin", async () => {
    const w = world();
    expect(await releaseAt(w, "v0.2.0")).toBe(w.v2);
    expect(git(w.release, "rev-parse", "HEAD")).toBe(w.v2);
    expect(git(w.release, "branch", "--show-current")).toBe("");
    expect(git(w.release, "remote", "get-url", "origin")).toBe(w.origin);
    expect(git(w.dev, "branch", "--show-current")).toBe("main");
  });

  it("boros install moves the heart's agent to the newest release, installed, proven and built", async () => {
    const w = world();
    const service = agent(w, w.dev);
    const steps: string[] = [];
    const step = (name: string) => async (dir: string) => {
      steps.push(`${name} ${dir}`);
      return { ok: true, output: "" };
    };
    const r = await adoptRelease({
      repo: w.dev,
      release: w.release,
      home: w.home,
      service,
      relaunch: async () => {
        steps.push("relaunch");
      },
      install: step("install"),
      smoke: step("smoke"),
      build: step("build"),
    });
    expect(r).toEqual({ status: "adopted", tag: "v0.2.0" });
    expect(git(w.release, "rev-parse", "HEAD")).toBe(w.v2);
    expect(steps).toEqual([`install ${w.release}`, `smoke ${w.release}`, `build ${w.release}`, "relaunch"]);
    const plist = readFileSync(service.plist, "utf8");
    expect(plist).toContain(`<string>${w.release}/apps/heart/src/boot.ts</string>`);
    expect(plist).toContain(`<key>WorkingDirectory</key><string>${w.release}</string>`);
    expect(plist).not.toContain(w.dev);
  });

  it("boros install leaves the heart on main while there is no release", async () => {
    const w = world();
    untag(w);
    const service = agent(w, w.dev);
    const r = await adoptRelease({
      repo: w.dev,
      release: w.release,
      home: w.home,
      service,
      relaunch: async () => {},
    });
    expect(r).toEqual({ status: "no-release" });
    expect(existsSync(w.release)).toBe(false);
    expect(readFileSync(service.plist, "utf8")).toContain(`<string>${w.dev}</string>`);
  });
});

describe("a heart running releases", { timeout: 60_000 }, () => {
  it("is not restarted by a merge into main and its checkout does not move", async () => {
    const w = world();
    await releaseAt(w, "v0.2.0");
    const t = updater(w, w.release);
    expect(await t.u.maybeUpdate()).toBe("idle");
    w.commit("a.txt", "3\n");
    git(w.dev, "pull", "-q", "--ff-only");
    t.u.merged(boros(w.dev));
    t.u.merged(boros(w.release));
    expect(t.u.holding()).toBe(false);
    expect(await t.u.maybeUpdate()).toBe("idle");
    expect(git(w.release, "rev-parse", "HEAD")).toBe(w.v2);
    expect(t.steps).toEqual([]);
    expect(t.notes).toEqual([]);
  });

  it("moves to a newer tag in semver order, installs changed dependencies, proves it and restarts", async () => {
    const w = world();
    await releaseAt(w, "v0.2.0");
    const t = updater(w, w.release);
    expect(await t.u.maybeUpdate()).toBe("idle");
    const v9 = w.commit("a.txt", "9\n", "v0.9.0");
    const v10 = w.commit("package.json", '{"x":1}\n', "v0.10.0");
    expect(await t.u.maybeUpdate()).toBe("restarting");
    expect(git(w.release, "rev-parse", "HEAD")).toBe(v10);
    expect(v9).not.toBe(v10);
    // Installed and proven in the staging checkout first (HEART-159), then installed and built where it runs.
    const staging = join(w.home, RELEASE_STAGING_DIR);
    expect(t.steps).toEqual([
      `install ${staging}`,
      `smoke ${staging}`,
      `install ${w.release}`,
      `build ${w.release}`,
      "restart",
    ]);
    expect(deploy(w)).toMatchObject({
      from: w.v2,
      to: v10,
      channel: "release",
      fromTag: "v0.2.0",
      toTag: "v0.10.0",
    });
  });

  it("moves to a newer tag at the next safe point, without waiting for the batch window (FIX-75)", async () => {
    const w = world();
    await releaseAt(w, "v0.2.0");
    const t = updater(w, w.release, { batchMs: 45 * 60_000 });
    expect(await t.u.maybeUpdate()).toBe("idle");
    const v3 = w.commit("a.txt", "3\n", "v0.2.1");
    expect(await t.u.maybeUpdate()).toBe("restarting");
    expect(git(w.release, "rev-parse", "HEAD")).toBe(v3);
    expect(t.steps.at(-1)).toBe("restart");
  });

  it("stays on its tag when the new one does not load and tries it again an hour later", async () => {
    const w = world();
    await releaseAt(w, "v0.2.0");
    let now = 0;
    const t = updater(w, w.release, { smoke: false, now: () => now });
    expect(await t.u.maybeUpdate()).toBe("idle");
    w.commit("a.txt", "3\n", "v0.3.0");
    expect(await t.u.maybeUpdate()).toBe("failed");
    expect(git(w.release, "rev-parse", "HEAD")).toBe(w.v2);
    expect(t.steps).not.toContain("restart");
    expect(t.notes.at(-1)).toContain(`tries v0.3.0 again in an hour (try 1 of ${RELEASE_TRIES})`);
    expect(blockedReleases(w.home)).toEqual([]);
    expect(await t.u.maybeUpdate()).toBe("idle");
    now += 3_600_000;
    expect(await t.u.maybeUpdate()).toBe("failed");
    expect(t.notes.at(-1)).toContain(`(try 2 of ${RELEASE_TRIES})`);
  });

  it("blocks a new tag that fails to load on every try", async () => {
    const w = world();
    await releaseAt(w, "v0.2.0");
    let now = 0;
    const t = updater(w, w.release, { smoke: false, now: () => now });
    await t.u.maybeUpdate();
    w.commit("a.txt", "3\n", "v0.3.0");
    for (let i = 0; i < RELEASE_TRIES; i++) {
      expect(await t.u.maybeUpdate()).toBe("failed");
      now += 3_600_000;
    }
    expect(t.notes.at(-1)).toContain("boros keeps running v0.2.0; v0.3.0 is not retried");
    expect(blockedReleases(w.home)).toEqual(["v0.3.0"]);
    expect(await t.u.maybeUpdate()).toBe("idle");
    expect(git(w.release, "rev-parse", "HEAD")).toBe(w.v2);
  });

  it("is rolled back to the previous tag when the new one does not stay up, and the tag is blocked", async () => {
    const w = world();
    await releaseAt(w, "v0.2.0");
    const t = updater(w, w.release);
    await t.u.maybeUpdate();
    w.commit("a.txt", "3\n", "v0.3.0");
    expect(await t.u.maybeUpdate()).toBe("restarting");
    const logs: string[] = [];
    for (let i = 0; i < MAX_BOOT_ATTEMPTS; i++)
      expect(deployGuard(w.home, w.release, (m) => logs.push(m))).toBe(false);
    expect(deployGuard(w.home, w.release, (m) => logs.push(m))).toBe(true);
    expect(git(w.release, "rev-parse", "HEAD")).toBe(w.v2);
    expect(blockedReleases(w.home)).toEqual(["v0.3.0"]);
    expect(logs[0]).toContain("v0.3.0 did not stay up");

    // The heart booted on the previous tag never moves to the blocked one again.
    const again = updater(w, w.release);
    expect(await again.u.maybeUpdate()).toBe("idle");
    expect(git(w.release, "rev-parse", "HEAD")).toBe(w.v2);
  });
});

describe("a heart still running from ~/Dev/boros", { timeout: 60_000 }, () => {
  it("moves to the release checkout at the newest tag and restarts its agent from there", async () => {
    const w = world();
    const service = agent(w, w.dev);
    writeFileSync(join(w.home, "state.db"), "state");
    const t = updater(w, w.dev, { service });
    expect(await t.u.maybeUpdate()).toBe("restarting");
    expect(git(w.release, "rev-parse", "HEAD")).toBe(w.v2);
    expect(git(w.dev, "branch", "--show-current")).toBe("main");
    expect(t.steps).toEqual([
      `install ${w.release}`,
      `smoke ${w.release}`,
      `build ${w.release}`,
      "relaunch",
      "restart",
    ]);
    expect(readFileSync(service.plist, "utf8")).toContain(
      `<key>WorkingDirectory</key><string>${w.release}</string>`,
    );
    expect(deploy(w)).toMatchObject({ channel: "migration", to: w.v2, toTag: "v0.2.0" });
    expect(readFileSync(join(w.home, "state.db"), "utf8")).toBe("state");
  });

  it("goes back to main when the release does not stay up after the move", async () => {
    const w = world();
    const service = agent(w, w.dev);
    const t = updater(w, w.dev, { service });
    expect(await t.u.maybeUpdate()).toBe("restarting");
    const relaunched: string[] = [];
    const guard = () =>
      deployGuard(w.home, w.release, () => {}, { relaunch: (s) => relaunched.push(s.label) });
    for (let i = 0; i < MAX_BOOT_ATTEMPTS; i++) expect(guard()).toBe(false);
    expect(guard()).toBe(true);
    expect(relaunched).toEqual(["dev.boros.heart"]);
    expect(readFileSync(service.plist, "utf8")).toContain(
      `<key>WorkingDirectory</key><string>${w.dev}</string>`,
    );
    expect(blockedReleases(w.home)).toEqual(["v0.2.0"]);
  });

  it("stays on main when the release does not load, says so and tries it again an hour later", async () => {
    const w = world();
    const service = agent(w, w.dev);
    let now = 0;
    const t = updater(w, w.dev, { service, smoke: false, now: () => now });
    expect(await t.u.maybeUpdate()).toBe("failed");
    expect(t.steps).not.toContain("restart");
    expect(readFileSync(service.plist, "utf8")).toContain(`<string>${w.dev}</string>`);
    expect(t.notes.at(-1)).toContain(`(try 1 of ${RELEASE_TRIES})`);
    expect(t.notes.at(-1)).toContain("tries again in an hour");
    expect(blockedReleases(w.home)).toEqual([]);
    expect(await t.u.maybeUpdate()).toBe("idle");
    now += 3_600_000;
    expect(await t.u.maybeUpdate()).toBe("failed");
    expect(t.notes.at(-1)).toContain(`(try 2 of ${RELEASE_TRIES})`);
  });

  it("blocks a release that fails to load on every try of the move", async () => {
    const w = world();
    const service = agent(w, w.dev);
    let now = 0;
    const t = updater(w, w.dev, { service, smoke: false, now: () => now });
    for (let i = 0; i < RELEASE_TRIES; i++) {
      expect(await t.u.maybeUpdate()).toBe("failed");
      now += 3_600_000;
    }
    expect(t.notes.at(-1)).toContain("boros keeps running from main; v0.2.0 is not retried");
    expect(blockedReleases(w.home)).toEqual(["v0.2.0"]);
    expect(readFileSync(service.plist, "utf8")).toContain(`<string>${w.dev}</string>`);
  });

  it("stays on main when the release checkout cannot be prepared, and tries again only an hour later", async () => {
    const w = world();
    mkdirSync(w.release);
    writeFileSync(join(w.release, "stray.txt"), "not a checkout\n");
    const service = agent(w, w.dev);
    const t = updater(w, w.dev, { service });
    expect(await t.u.maybeUpdate()).toBe("failed");
    expect(t.notes.at(-1)).toContain("exists and is not a git checkout");
    expect(t.notes.at(-1)).toContain("tries again in an hour");
    expect(await t.u.maybeUpdate()).toBe("idle");
    expect(t.notes).toHaveLength(1);
    expect(blockedReleases(w.home)).toEqual([]);
    expect(readFileSync(service.plist, "utf8")).toContain(`<string>${w.dev}</string>`);
  });

  it("keeps running from main while no tag exists, with one notification, and still follows main", async () => {
    const w = world();
    untag(w);
    const service = agent(w, w.dev);
    const t = updater(w, w.dev, { service });
    expect(await t.u.maybeUpdate()).toBe("idle");
    expect(await t.u.maybeUpdate()).toBe("idle");
    expect(t.notes).toHaveLength(1);
    expect(t.notes[0]).toContain("No vX.Y.Z release of boros exists yet");
    expect(existsSync(w.release)).toBe(false);
    const next = w.commit("a.txt", "3\n");
    t.u.merged(boros(w.dev));
    expect(await t.u.maybeUpdate()).toBe("restarting");
    expect(git(w.dev, "rev-parse", "HEAD")).toBe(next);
  });
});

describe("boros status", { timeout: 60_000 }, () => {
  /** The heart's answer: the build it booted on and the folder it runs from. */
  const answers =
    (version: string, checkout: string, commit = "0123456789abcdef") =>
    async () => ({
      heart: { version, commit },
      checkout,
    });
  const silent = async (): Promise<never> => {
    throw new Error("fetch failed");
  };

  it("names the release the heart runs, its checkout and the newest available", async () => {
    const w = world();
    await releaseAt(w, "v0.1.0");
    const status = (tag: string, remote: string[] | null) =>
      releaseStatus({
        release: w.release,
        home: w.home,
        repo: w.dev,
        remoteTags: async () => remote,
        heart: answers(tag, w.release),
      });
    expect(await status("0.1.0", ["v0.1.0", "v0.2.0", "v0.3.0"])).toBe(
      `Release: the heart runs v0.1.0 from the release checkout ${w.release} (newest release v0.3.0).`,
    );
    blockRelease(w.home, "v0.3.0");
    expect(await status("0.1.0", null)).toBe(
      `Release: the heart runs v0.1.0 from the release checkout ${w.release} (newest release v0.2.0; release v0.3.0 was refused).`,
    );
  });

  it("says the release the heart booted on, not what the checkout moved to since", async () => {
    const w = world();
    await releaseAt(w, "v0.2.0");
    expect(
      await releaseStatus({
        release: w.release,
        home: w.home,
        repo: w.dev,
        remoteTags: async () => null,
        heart: answers("0.1.0", w.release),
      }),
    ).toBe(`Release: the heart runs v0.1.0 from the release checkout ${w.release} (newest release v0.2.0).`);
  });

  it("says a heart whose release was refused runs main from the development checkout", async () => {
    const w = world();
    await releaseAt(w, "v0.2.0");
    blockRelease(w.home, "v0.2.0");
    expect(
      await releaseStatus({
        release: w.release,
        home: w.home,
        repo: w.dev,
        remoteTags: async () => null,
        heart: answers("0.2.0-dev+0123456", w.dev),
      }),
    ).toBe(
      `Release: the heart runs main at 0123456 from the development checkout ${w.dev} (newest release v0.1.0; release v0.2.0 was refused).`,
    );
  });

  it("names no folder when an older heart does not say where it runs", async () => {
    const w = world();
    expect(
      await releaseStatus({
        release: w.release,
        home: w.home,
        repo: w.dev,
        remoteTags: async () => null,
        heart: async () => ({ heart: { version: "0.2.0", commit: "abcdef0123456" }, checkout: null }),
      }),
    ).toBe("Release: the heart runs v0.2.0 (up to date).");
  });

  it("says it is a guess when the heart does not answer", async () => {
    const w = world();
    const status = () =>
      releaseStatus({
        release: w.release,
        home: w.home,
        repo: w.dev,
        remoteTags: async () => null,
        heart: silent,
      });
    expect(await status()).toBe(
      `Release: the heart did not answer (fetch failed), so this is a guess: it runs main from ${w.dev} (newest release v0.2.0).`,
    );
    await releaseAt(w, "v0.1.0");
    expect(await status()).toBe(
      `Release: the heart did not answer (fetch failed), so this is a guess: it runs v0.1.0 from ${w.release} (newest release v0.2.0).`,
    );
  });
});

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { HealthFacts } from "./health";
import type { CommandOutcome } from "./launchctl";
import { GUARD_BOOT_ATTEMPTS, ROLLBACK_REQUEST_FILE, startRollback } from "./rollback";
import { emptyStatus } from "./status";
import { tempDir } from "./test-support";
import { ROLLBACK_HOLD_MS, Watchdog } from "./watchdog";

const SERVICE = "gui/501/dev.boros.heart";
const MIN = 60_000;

/** A release checkout with tags v1.2.1, v1.2.2 and v1.2.3, one commit each. */
function releaseRepo(root: string): { dir: string; commit: (tag: string) => string } {
  const dir = join(root, "release");
  mkdirSync(dir, { recursive: true });
  const g = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
      cwd: dir,
      stdio: "pipe",
    })
      .toString()
      .trim();
  g("init", "-q");
  for (const tag of ["v1.2.1", "v1.2.2", "v1.2.3"]) {
    writeFileSync(join(dir, "version.txt"), tag);
    g("add", ".");
    g("commit", "-q", "-m", tag);
    g("tag", tag);
  }
  return { dir, commit: (tag) => g("rev-parse", `${tag}^{commit}`) };
}

function facts(over: Partial<HealthFacts>): HealthFacts {
  return {
    version: "1.2.2",
    uptimeSeconds: 3600,
    lastTickAt: null,
    runningCards: 0,
    update: { state: "idle", drainDeadline: null },
    ...over,
  };
}

/** A watchdog over a temporary state folder and release checkout, with a fake clock, health and launchctl. */
function setup() {
  const root = tempDir("rollback");
  const home = join(root, "home");
  const stateDir = join(home, "watchdog");
  mkdirSync(stateDir, { recursive: true });
  const repo = releaseRepo(root);
  let now = new Date("2026-12-12T10:00:00Z").getTime();
  let version = "1.2.2";
  let uptime = 3600;
  let print: CommandOutcome = { ok: true, detail: "last exit code = 0" };
  let down = false;
  const commands: string[][] = [];
  const notified: Array<{ title: string; body: string }> = [];
  const log: string[] = [];
  const watchdog = new Watchdog({
    now: () => new Date(now),
    health: async () =>
      down
        ? { ok: false, error: "the health endpoint did not answer within 10 seconds" }
        : {
            ok: true,
            facts: facts({ version, uptimeSeconds: uptime, lastTickAt: new Date(now - 5_000).toISOString() }),
          },
    launchctl: async (args) => {
      commands.push(args);
      return args[0] === "print" ? print : { ok: true, detail: "" };
    },
    heartService: SERVICE,
    notify: async (title, body) => {
      notified.push({ title, body });
    },
    log: (line) => log.push(line),
    waitingFor: () => null,
    stateDir,
    status: emptyStatus(new Date(now)),
    home,
    releaseDir: repo.dir,
  });
  const deployFile = join(home, "deploy.json");
  const t = {
    home,
    stateDir,
    repo,
    watchdog,
    notified,
    log,
    restarts: () => commands.filter((c) => c[0] !== "print"),
    deploy: (): Record<string, unknown> | null =>
      existsSync(deployFile) ? JSON.parse(readFileSync(deployFile, "utf8")) : null,
    writeDeploy: (record: Record<string, unknown>) => writeFileSync(deployFile, JSON.stringify(record)),
    blocked: (): string[] => {
      const file = join(home, "release-blocked.json");
      return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
    },
    advance: (ms: number) => {
      now += ms;
    },
    /** The heart, seen on 1.2.2, moved to 1.2.3 by a clean restart (a release update). */
    deployed: async () => {
      await watchdog.check();
      now += MIN;
      version = "1.2.3";
      uptime = 10;
      await watchdog.check();
    },
    /** The heart crashed and launchd started it again: a new process, last exit an error. */
    crash: async (after: number) => {
      now += after;
      uptime = 10;
      print = { ok: true, detail: "last exit code = 1" };
      await watchdog.check();
    },
    goDown: () => {
      down = true;
    },
    keepRunning: (ms: number) => {
      now += ms;
      uptime += ms / 1000;
    },
  };
  return t;
}

describe("crash-loop rollback", () => {
  it("rolls a release that crashed 3 times within 10 minutes of its deploy back to the previous good tag, blocks it, restarts the heart and notifies", async () => {
    const t = setup();
    await t.deployed();
    await t.crash(2 * MIN);
    await t.crash(2 * MIN);
    expect(t.deploy()).toBeNull();
    await t.crash(2 * MIN);

    expect(t.deploy()).toMatchObject({
      from: t.repo.commit("v1.2.2"),
      to: t.repo.commit("v1.2.3"),
      attempts: GUARD_BOOT_ATTEMPTS,
      channel: "release",
      fromTag: "v1.2.2",
      toTag: "v1.2.3",
      reason: expect.stringContaining("crashed 3 times within 10 minutes"),
    });
    expect(t.blocked()).toEqual(["v1.2.3"]);
    expect(t.restarts()).toEqual([
      ["kill", "SIGTERM", SERVICE],
      ["kickstart", SERVICE],
    ]);
    expect(t.notified.at(-1)).toEqual({
      title: expect.stringContaining("rolling back"),
      body: expect.stringContaining("goes back to v1.2.2"),
    });
    expect(t.watchdog.status().steps.at(-1)).toMatchObject({ kind: "rollback" });
  });

  it("does not roll back for 3 crashes spread over more than 10 minutes", async () => {
    const t = setup();
    await t.deployed();
    await t.crash(2 * MIN);
    await t.crash(5 * MIN);
    await t.crash(6 * MIN);
    expect(t.deploy()).toBeNull();
    expect(t.restarts()).toEqual([]);
  });

  it("does not roll back a release deployed more than an hour ago", async () => {
    const t = setup();
    await t.deployed();
    t.keepRunning(61 * MIN);
    await t.watchdog.check();
    await t.crash(2 * MIN);
    await t.crash(2 * MIN);
    await t.crash(2 * MIN);
    expect(t.deploy()).toBeNull();
    expect(t.blocked()).toEqual([]);
  });

  it("does not roll back a version whose deploy time it does not know (running before the watchdog saw it)", async () => {
    const t = setup();
    await t.watchdog.check();
    await t.crash(2 * MIN);
    await t.crash(2 * MIN);
    await t.crash(2 * MIN);
    expect(t.deploy()).toBeNull();
  });

  it("leaves a release alone that the deploy guard already rolled back", async () => {
    const t = setup();
    await t.deployed();
    const record = {
      from: "abc",
      to: "def",
      at: "x",
      attempts: 4,
      channel: "release",
      toTag: "v1.2.3",
      rolledBack: true,
    };
    t.writeDeploy(record);
    await t.crash(2 * MIN);
    await t.crash(2 * MIN);
    await t.crash(2 * MIN);
    expect(t.deploy()).toEqual(record);
    expect(t.blocked()).toEqual([]);
    expect(t.restarts()).toEqual([]);
    expect(t.log.some((l) => l.includes("the deploy guard already rolled back"))).toBe(true);
  });

  it("restarts no heart while the deploy guard installs the older release, and climbs the ladder after the hold", async () => {
    const t = setup();
    await t.deployed();
    await t.crash(2 * MIN);
    await t.crash(2 * MIN);
    await t.crash(2 * MIN);
    expect(t.restarts()).toHaveLength(2);
    t.goDown();
    t.advance(ROLLBACK_HOLD_MS - MIN);
    await t.watchdog.check();
    expect(t.restarts()).toHaveLength(2);
    t.advance(MIN);
    await t.watchdog.check();
    expect(t.restarts().at(-1)).toEqual(["kickstart", "-k", SERVICE]);
  });
});

describe("boros watchdog rollback", () => {
  it("rolls the running release back to the previous good tag on request, without crashes", async () => {
    const t = setup();
    await t.deployed();
    writeFileSync(join(t.stateDir, ROLLBACK_REQUEST_FILE), "");
    await t.watchdog.poll();
    expect(t.deploy()).toMatchObject({
      fromTag: "v1.2.2",
      toTag: "v1.2.3",
      attempts: GUARD_BOOT_ATTEMPTS,
      reason: expect.stringContaining("by hand"),
    });
    expect(t.blocked()).toEqual(["v1.2.3"]);
    expect(t.restarts()).toEqual([
      ["kill", "SIGTERM", SERVICE],
      ["kickstart", SERVICE],
    ]);
    expect(t.watchdog.status().steps.at(-1)).toMatchObject({ kind: "rollback" });
    expect(existsSync(join(t.stateDir, ROLLBACK_REQUEST_FILE))).toBe(false);
  });

  it("refuses, and says why, when the heart does not run a release", async () => {
    const t = setup();
    writeFileSync(join(t.stateDir, ROLLBACK_REQUEST_FILE), "");
    await t.watchdog.poll();
    expect(t.restarts()).toEqual([]);
    expect(t.watchdog.status().steps.at(-1)).toMatchObject({ kind: "rollback-refused" });
  });
});

describe("startRollback", () => {
  it("keeps the request file name boros watchdog rollback writes (apps/heart cli/watchdog.ts)", () => {
    expect(ROLLBACK_REQUEST_FILE).toBe("rollback-request");
  });

  it("falls back to the newest older tag that is not blocked when it never saw the previous version", () => {
    const t = setup();
    writeFileSync(join(t.home, "release-blocked.json"), JSON.stringify(["v1.2.2"]));
    const r = startRollback({
      home: t.home,
      repoDir: t.repo.dir,
      failing: "v1.2.3",
      seenPrevious: null,
      reason: "x",
      now: new Date(),
    });
    expect(r).toEqual({ ok: true, target: "v1.2.1" });
    expect(t.deploy()).toMatchObject({ from: t.repo.commit("v1.2.1"), fromTag: "v1.2.1" });
    expect(t.blocked()).toEqual(["v1.2.2", "v1.2.3"]);
  });

  it("uses up the boots of a release the deploy guard is still counting, keeping what ran before", () => {
    const t = setup();
    t.writeDeploy({
      from: "aaa111",
      to: "bbb222",
      at: "x",
      attempts: 1,
      channel: "release",
      fromTag: "v1.2.2",
      toTag: "v1.2.3",
    });
    const r = startRollback({
      home: t.home,
      repoDir: t.repo.dir,
      failing: "v1.2.3",
      seenPrevious: null,
      reason: "why",
      now: new Date(),
    });
    expect(r).toEqual({ ok: true, target: "v1.2.2" });
    expect(t.deploy()).toMatchObject({ from: "aaa111", attempts: GUARD_BOOT_ATTEMPTS, reason: "why" });
  });

  it("refuses when no older release is left", () => {
    const t = setup();
    const r = startRollback({
      home: t.home,
      repoDir: t.repo.dir,
      failing: "v1.2.1",
      seenPrevious: null,
      reason: "x",
      now: new Date(),
    });
    expect(r.ok).toBe(false);
    expect(t.deploy()).toBeNull();
  });
});

import { existsSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { listBackups } from "./backup";
import { cleanSessionTemp, DISK_FLOOR_BYTES, endedSessions } from "./disk";
import type { HealthFacts, HealthResult } from "./health";
import type { CommandOutcome } from "./launchctl";
import { emptyStatus, loadStatus, RESTART_REQUEST_FILE, STATUS_FILE } from "./status";
import { tempDir } from "./test-support";
import { dataVolume, knownImage } from "./volume";
import {
  BACKUP_RETRY_MS,
  DISK_CLEAN_RETRY_MS,
  GAVE_UP_RETRY_MS,
  HEALTH_INTERVAL_MS,
  lastExit,
  MOUNT_RETRY_MS,
  RUNG_WAIT_MS,
  Watchdog,
} from "./watchdog";

const SERVICE = "gui/501/dev.boros.heart";
const MIN = 60_000;

function facts(over: Partial<HealthFacts> = {}): HealthFacts {
  return {
    version: "1.2.3",
    uptimeSeconds: 3600,
    lastTickAt: null,
    runningCards: 0,
    update: { state: "idle", drainDeadline: null },
    ...over,
  };
}

const TIMEOUT: HealthResult = { ok: false, error: "the health endpoint did not answer within 10 seconds" };
const REFUSED: HealthResult = { ok: false, error: "the health endpoint is unreachable: ECONNREFUSED" };

/** A watchdog with a fake clock, health client, launchctl and notifier. */
function setup(backups: { dbFile: string; dir: string } | null = null) {
  const dir = tempDir("ladder");
  let now = new Date("2026-12-09T10:00:00Z").getTime();
  let health: (at: Date) => HealthResult = (at) => ({
    ok: true,
    facts: facts({ lastTickAt: new Date(at.getTime() - 10_000).toISOString() }),
  });
  let print: CommandOutcome = { ok: true, detail: "last exit code = 0" };
  let waiting: string | null = null;
  let notifyFails = false;
  const commands: string[][] = [];
  const notified: Array<{ title: string; body: string }> = [];
  const log: string[] = [];
  const watchdog = new Watchdog({
    now: () => new Date(now),
    health: async () => health(new Date(now)),
    launchctl: async (args) => {
      commands.push(args);
      return args[0] === "print" ? print : { ok: true, detail: "" };
    },
    heartService: SERVICE,
    notify: async (title, body) => {
      notified.push({ title, body });
      if (notifyFails) throw new Error("push refused");
    },
    log: (line) => log.push(line),
    waitingFor: () => waiting,
    stateDir: dir,
    status: emptyStatus(new Date(now)),
    // The ladder's tests read neither the machine's disk nor its volumes.
    volume: { missing: () => null, image: () => null, mount: async () => ({ ok: true, detail: "" }) },
    disk: { free: () => null, clean: async () => ({ freed: [], problems: [] }) },
    backups,
  });
  const restarts = () => commands.filter((c) => c[0] !== "print");
  return {
    dir,
    watchdog,
    commands,
    restarts,
    notified,
    log,
    clock: () => new Date(now),
    advance: (ms: number) => {
      now += ms;
    },
    healthy: () => {
      health = (at) => ({
        ok: true,
        facts: facts({ lastTickAt: new Date(at.getTime() - 10_000).toISOString() }),
      });
    },
    answer: (result: HealthResult | ((at: Date) => HealthResult)) => {
      health = typeof result === "function" ? result : () => result;
    },
    setPrint: (p: CommandOutcome) => {
      print = p;
    },
    waitFor: (volume: string | null) => {
      waiting = volume;
    },
    failNotifications: () => {
      notifyFails = true;
    },
  };
}

describe("the restart ladder", () => {
  it("leaves a healthy heart alone", async () => {
    const t = setup();
    await t.watchdog.check();
    expect(t.restarts()).toEqual([]);
    expect(t.watchdog.status().lastReading?.state).toBe("healthy");
  });

  it("restarts the heart gracefully when its health endpoint does not answer within 10 seconds", async () => {
    const t = setup();
    t.answer(TIMEOUT);
    await t.watchdog.check();
    expect(t.restarts()).toEqual([
      ["kill", "SIGTERM", SERVICE],
      ["kickstart", SERVICE],
    ]);
    expect(t.log.some((l) => l.startsWith("graceful-restart:"))).toBe(true);
    expect(t.notified).toEqual([
      { title: expect.stringContaining("restarting"), body: expect.stringContaining("did not answer") },
    ]);
  });

  it("restarts the heart gracefully when it reports no tick for 5 minutes", async () => {
    const t = setup();
    t.answer((at) => ({
      ok: true,
      facts: facts({ lastTickAt: new Date(at.getTime() - 5 * MIN).toISOString() }),
    }));
    await t.watchdog.check();
    expect(t.restarts().at(-1)).toEqual(["kickstart", SERVICE]);
    expect(t.notified[0]?.body).toContain("no tick for 5 minutes");
  });

  it("leaves a heart alone that ticked 4 minutes ago", async () => {
    const t = setup();
    t.answer((at) => ({
      ok: true,
      facts: facts({ lastTickAt: new Date(at.getTime() - 4 * MIN).toISOString() }),
    }));
    await t.watchdog.check();
    expect(t.restarts()).toEqual([]);
  });

  it("restarts forcefully when the heart is still unhealthy 2 minutes after the graceful restart", async () => {
    const t = setup();
    t.answer(TIMEOUT);
    await t.watchdog.check();
    t.advance(RUNG_WAIT_MS - 1000);
    await t.watchdog.check();
    expect(t.restarts()).toHaveLength(2);
    t.advance(1000);
    await t.watchdog.check();
    expect(t.restarts().at(-1)).toEqual(["kickstart", "-k", SERVICE]);
    expect(t.log.some((l) => l.startsWith("forced-restart:"))).toBe(true);
    expect(t.notified.map((n) => n.title)).toEqual([
      expect.stringContaining("restarting"),
      expect.stringContaining("forcing"),
    ]);
  });

  it("says it gives up after the forced restart failed, and climbs again later", async () => {
    const t = setup();
    t.answer(TIMEOUT);
    await t.watchdog.check();
    t.advance(RUNG_WAIT_MS);
    await t.watchdog.check();
    t.advance(RUNG_WAIT_MS);
    await t.watchdog.check();
    expect(t.notified.at(-1)?.title).toContain("does not recover");
    expect(t.restarts()).toHaveLength(3);
    t.advance(GAVE_UP_RETRY_MS);
    await t.watchdog.check();
    expect(t.restarts().slice(-2)).toEqual([
      ["kill", "SIGTERM", SERVICE],
      ["kickstart", SERVICE],
    ]);
  });

  it("stops climbing and says so when the heart is healthy again", async () => {
    const t = setup();
    t.answer(TIMEOUT);
    await t.watchdog.check();
    t.healthy();
    t.advance(HEALTH_INTERVAL_MS);
    await t.watchdog.check();
    t.advance(RUNG_WAIT_MS);
    await t.watchdog.check();
    expect(t.restarts()).toHaveLength(2);
    expect(t.notified.at(-1)?.title).toContain("healthy again");
    expect(t.watchdog.status().ladder.rung).toBe("idle");
  });

  it("never restarts a heart that waits for its volume", async () => {
    const t = setup();
    t.waitFor("/Volumes/borosEnv");
    t.answer(REFUSED);
    await t.watchdog.check();
    t.advance(10 * MIN);
    await t.watchdog.check();
    expect(t.restarts()).toEqual([]);
    expect(t.watchdog.status().lastReading).toMatchObject({ state: "waiting" });
  });

  it("gives a heart that refuses connections a minute to come back by itself", async () => {
    const t = setup();
    t.answer(REFUSED);
    await t.watchdog.check();
    t.advance(HEALTH_INTERVAL_MS);
    await t.watchdog.check();
    expect(t.restarts()).toEqual([]);
    t.advance(HEALTH_INTERVAL_MS);
    await t.watchdog.check();
    expect(t.restarts()).toHaveLength(2);
  });

  it("leaves a heart alone while it drains for an update", async () => {
    const t = setup();
    t.answer((at) => ({
      ok: true,
      facts: facts({
        lastTickAt: new Date(at.getTime() - 20 * MIN).toISOString(),
        update: { state: "updating", drainDeadline: new Date(at.getTime() + MIN).toISOString() },
      }),
    }));
    await t.watchdog.check();
    expect(t.restarts()).toEqual([]);
  });

  it("keeps climbing when notifying fails, and logs it", async () => {
    const t = setup();
    t.failNotifications();
    t.answer(TIMEOUT);
    await t.watchdog.check();
    t.advance(RUNG_WAIT_MS);
    await t.watchdog.check();
    expect(t.restarts().at(-1)).toEqual(["kickstart", "-k", SERVICE]);
    expect(t.log.some((l) => l.includes("push refused"))).toBe(true);
  });
});

describe("boros watchdog restart", () => {
  it("restarts the heart gracefully on request, without notifying the user who asked", async () => {
    const t = setup();
    writeFileSync(join(t.dir, RESTART_REQUEST_FILE), "");
    await t.watchdog.poll();
    expect(t.restarts()).toEqual([
      ["kill", "SIGTERM", SERVICE],
      ["kickstart", SERVICE],
    ]);
    expect(t.notified).toEqual([]);
    expect(t.watchdog.status().steps.map((s) => s.kind)).toEqual(["restart-requested", "graceful-restart"]);
    // The request is taken once.
    t.advance(HEALTH_INTERVAL_MS);
    await t.watchdog.poll();
    expect(t.restarts()).toHaveLength(2);
  });
});

describe("crash count", () => {
  async function restartedHeart(print: CommandOutcome) {
    const t = setup();
    t.setPrint(print);
    await t.watchdog.check();
    t.advance(10 * MIN);
    t.answer((at) => ({ ok: true, facts: facts({ uptimeSeconds: 30, lastTickAt: at.toISOString() }) }));
    await t.watchdog.check();
    return t;
  }

  it("counts a restart the watchdog did not order whose last exit was an error", async () => {
    const t = await restartedHeart({ ok: true, detail: "\tlast exit code = 1\n" });
    expect(t.watchdog.status().crashes).toBe(1);
    expect(t.watchdog.status().steps.at(-1)).toMatchObject({ kind: "crash" });
  });

  it("does not count a clean restart (an update)", async () => {
    const t = await restartedHeart({ ok: true, detail: "\tlast exit code = 0\n" });
    expect(t.watchdog.status().crashes).toBe(0);
  });

  it("does not count a restart the watchdog ordered", async () => {
    const t = setup();
    t.setPrint({ ok: true, detail: "last terminating signal = Killed: 9" });
    await t.watchdog.check();
    t.answer(TIMEOUT);
    t.advance(HEALTH_INTERVAL_MS);
    await t.watchdog.check();
    t.answer((at) => ({ ok: true, facts: facts({ uptimeSeconds: 10, lastTickAt: at.toISOString() }) }));
    t.advance(HEALTH_INTERVAL_MS);
    await t.watchdog.check();
    expect(t.watchdog.status().crashes).toBe(0);
  });

  it("reads launchd's last exit", () => {
    expect(lastExit({ ok: true, detail: "last exit code = 78: EX_CONFIG" })).toBe("exit code 78");
    expect(lastExit({ ok: true, detail: "last terminating signal = Segmentation fault: 11" })).toBe(
      "signal Segmentation fault: 11",
    );
    expect(lastExit({ ok: true, detail: "last exit code = 0" })).toBeNull();
    expect(lastExit({ ok: false, detail: "Could not find service" })).toBeNull();
  });
});

describe("the status file", () => {
  it("keeps the names boros watchdog reads (apps/heart cli/watchdog.ts)", () => {
    expect([STATUS_FILE, RESTART_REQUEST_FILE]).toEqual(["status.json", "restart-request"]);
  });

  it("keeps the last reading, the steps and the crash count for boros watchdog status", async () => {
    const t = setup();
    t.answer(TIMEOUT);
    await t.watchdog.check();
    const loaded = loadStatus(t.dir, new Date());
    expect(loaded.lastReading).toMatchObject({ state: "unhealthy" });
    expect(loaded.steps.map((s) => s.kind)).toEqual(["graceful-restart"]);
    expect(loaded.crashes).toBe(0);
  });
});

/** A boros data folder with a state.db whose sessions table holds `sessions` (id → state), and their temp folders. */
function dataFolder(sessions: Record<string, string>, folders: string[]) {
  const home = tempDir("home");
  const db = new DatabaseSync(join(home, "state.db"));
  db.exec("CREATE TABLE sessions (id TEXT PRIMARY KEY, state TEXT NOT NULL)");
  const insert = db.prepare("INSERT INTO sessions (id, state) VALUES (?, ?)");
  for (const [id, state] of Object.entries(sessions)) insert.run(id, state);
  db.close();
  for (const name of folders) {
    mkdirSync(join(home, "tmp", name), { recursive: true });
    writeFileSync(join(home, "tmp", name, "big.bin"), Buffer.alloc(64 * 1024, 1));
  }
  return home;
}

describe("the disk floor", () => {
  /** A watchdog over `home` whose disk reports `free()` bytes; the cleanup is the real one. */
  function diskSetup(home: string, free: () => number) {
    const t = setup();
    const cleanups: number[] = [];
    const watchdog = new Watchdog({
      now: t.clock,
      health: async () => ({ ok: true, facts: facts({ lastTickAt: new Date().toISOString() }) }),
      launchctl: async () => ({ ok: true, detail: "" }),
      heartService: SERVICE,
      notify: async (title, body) => {
        t.notified.push({ title, body });
      },
      log: (line) => t.log.push(line),
      waitingFor: () => null,
      stateDir: join(home, "watchdog"),
      status: emptyStatus(new Date()),
      volume: { missing: () => null, image: () => null, mount: async () => ({ ok: true, detail: "" }) },
      disk: {
        free,
        clean: () => {
          cleanups.push(t.clock().getTime());
          return cleanSessionTemp({
            tempRoot: join(home, "tmp"),
            ended: () => endedSessions(join(home, "state.db")),
          });
        },
      },
    });
    return { ...t, watchdog, cleanups };
  }

  it("under the hard floor, deletes only temporary folders of ended sessions and notifies what it freed", async () => {
    const home = dataFolder({ old: "ended", live: "running", waiting: "waiting_user" }, [
      "old",
      "live",
      "waiting",
      "unknown",
    ]);
    const t = diskSetup(home, () => DISK_FLOOR_BYTES - 1);
    await t.watchdog.check();
    expect(readdirSync(join(home, "tmp")).sort()).toEqual(["live", "unknown", "waiting"]);
    expect(t.notified).toEqual([
      {
        title: "boros watchdog: disk space freed",
        body: expect.stringMatching(
          /^freed \d+ KB under the disk floor .*deleted 1 temporary folder of ended sessions/,
        ),
      },
    ]);
    expect(t.log.some((l) => l.includes(join(home, "tmp", "old")))).toBe(true);
  });

  it("leaves every folder alone above the floor", async () => {
    const home = dataFolder({ old: "ended" }, ["old"]);
    const t = diskSetup(home, () => DISK_FLOOR_BYTES);
    await t.watchdog.check();
    expect(readdirSync(join(home, "tmp"))).toEqual(["old"]);
    expect(t.cleanups).toEqual([]);
    expect(t.notified).toEqual([]);
  });

  it("deletes nothing when the heart's database cannot be read", async () => {
    const home = dataFolder({}, ["old"]);
    writeFileSync(join(home, "state.db"), "not a database");
    const t = diskSetup(home, () => 0);
    await t.watchdog.check();
    expect(readdirSync(join(home, "tmp"))).toEqual(["old"]);
    expect(t.log.some((l) => l.includes("cannot read the sessions in"))).toBe(true);
    expect(t.notified).toEqual([
      { title: "boros watchdog: the disk is full", body: expect.stringContaining("no temporary folder") },
    ]);
  });

  it("cleans again only after a pause, and says the disk is full only once", async () => {
    const home = dataFolder({}, []);
    const t = diskSetup(home, () => 0);
    await t.watchdog.check();
    t.advance(HEALTH_INTERVAL_MS);
    await t.watchdog.check();
    expect(t.cleanups).toHaveLength(1);
    t.advance(DISK_CLEAN_RETRY_MS);
    await t.watchdog.check();
    expect(t.cleanups).toHaveLength(2);
    expect(t.notified.map((n) => n.title)).toEqual(["boros watchdog: the disk is full"]);
  });
});

describe("a missing data volume", () => {
  /** A data folder on a volume of a fake /Volumes, unmounted until `mount()` succeeds. */
  function volumeSetup(image: string | null) {
    const t = setup();
    // Realpath: the watchdog resolves /tmp to /private/tmp on macOS.
    const volumes = realpathSync(tempDir("volumes"));
    const home = join(volumes, "borosData", "boros-home");
    const plist = join(tempDir("agents"), "dev.boros.volume.plist");
    if (image)
      writeFileSync(
        plist,
        `<plist><dict><key>EnvironmentVariables</key><dict><key>BOROS_VOLUME_MOUNT</key><string>${join(volumes, "borosData")}</string><key>BOROS_VOLUME_IMAGE</key><string>${image}</string></dict></dict></plist>`,
      );
    let mounted = false;
    let mountWorks = false;
    let healthReads = 0;
    const mounts: Array<{ volume: string; image: string | null }> = [];
    const real = dataVolume(home, { volumes, isMountPoint: () => mounted, plistFile: plist });
    const watchdog = new Watchdog({
      now: t.clock,
      health: async () => {
        healthReads += 1;
        return TIMEOUT;
      },
      launchctl: async (args) => {
        t.commands.push(args);
        return { ok: true, detail: "" };
      },
      heartService: SERVICE,
      notify: async (title, body) => {
        t.notified.push({ title, body });
      },
      log: (line) => t.log.push(line),
      waitingFor: () => null,
      stateDir: join(home, "watchdog"),
      status: emptyStatus(new Date()),
      volume: {
        ...real,
        mount: async (volume, img) => {
          mounts.push({ volume, image: img });
          if (mountWorks) mounted = true;
          return mountWorks ? { ok: true, detail: "" } : { ok: false, detail: "hdiutil: attach failed" };
        },
      },
      disk: { free: () => null, clean: async () => ({ freed: [], problems: [] }) },
    });
    return {
      ...t,
      watchdog,
      volumes,
      mounts,
      healthReads: () => healthReads,
      mountWorks: () => {
        mountWorks = true;
      },
    };
  }

  it("notifies once, tries to mount the known image and never creates folders on the missing path", async () => {
    const t = volumeSetup("/Volumes/HD/borosData.sparsebundle");
    for (let i = 0; i < 5; i++) {
      await t.watchdog.poll();
      t.advance(HEALTH_INTERVAL_MS);
    }
    expect(t.notified).toEqual([
      {
        title: "boros watchdog: the data volume is missing",
        body: expect.stringContaining("/Volumes/HD/borosData.sparsebundle"),
      },
    ]);
    expect(t.mounts).toEqual([
      { volume: join(t.volumes, "borosData"), image: "/Volumes/HD/borosData.sparsebundle" },
    ]);
    expect(readdirSync(t.volumes)).toEqual([]);
    expect(t.healthReads()).toBe(0);
    expect(t.commands).toEqual([]);
  });

  it("tries to mount again after a pause, then watches the heart again once the volume is back", async () => {
    const t = volumeSetup("/Volumes/HD/borosData.sparsebundle");
    await t.watchdog.poll();
    t.advance(MOUNT_RETRY_MS - 1);
    await t.watchdog.poll();
    expect(t.mounts).toHaveLength(1);
    t.mountWorks();
    t.advance(1);
    await t.watchdog.poll();
    expect(t.mounts).toHaveLength(2);
    expect(t.healthReads()).toBe(1);
    expect(t.log).toContain(`the data volume ${join(t.volumes, "borosData")} is mounted again`);
    expect(t.notified.filter((n) => n.title.includes("volume"))).toHaveLength(1);
  });

  it("mounts the volume by name when no disk image is known", async () => {
    const t = volumeSetup(null);
    await t.watchdog.poll();
    expect(t.mounts).toEqual([{ volume: join(t.volumes, "borosData"), image: null }]);
    expect(t.notified[0]?.body).toContain("no disk image known");
    expect(existsSync(join(t.volumes, "borosData"))).toBe(false);
  });

  it("reads the known image only for the data folder's volume", () => {
    const plist = join(tempDir("agents"), "dev.boros.volume.plist");
    writeFileSync(
      plist,
      "<dict><key>BOROS_VOLUME_MOUNT</key><string>/Volumes/borosData</string><key>BOROS_VOLUME_IMAGE</key><string>/Volumes/HD/a &amp; b.sparsebundle</string></dict>",
    );
    expect(knownImage(plist, "/Volumes/borosData")).toBe("/Volumes/HD/a & b.sparsebundle");
    expect(knownImage(plist, "/Volumes/other")).toBeNull();
    expect(knownImage(join(tempDir("agents"), "none.plist"), "/Volumes/borosData")).toBeNull();
  });

  it("sees no volume for a data folder on the system disk", () => {
    const home = tempDir("home");
    expect(dataVolume(home, { volumes: tempDir("volumes"), isMountPoint: () => false }).missing()).toBeNull();
  });
});

describe("the daily backup", () => {
  const HOUR = 60 * MIN;

  function withDatabase() {
    const dbFile = join(tempDir("data"), "state.db");
    const db = new DatabaseSync(dbFile);
    db.exec("CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('x')");
    db.close();
    const dir = join(tempDir("data"), "backups");
    return { ...setup({ dbFile, dir }), dbFile, backups: dir };
  }

  it("backs up the state database at the first poll, and again once a day passes", async () => {
    const t = withDatabase();
    await t.watchdog.poll();
    expect(listBackups(t.backups).map((b) => b.kind)).toEqual(["daily"]);
    t.advance(23 * HOUR);
    await t.watchdog.poll();
    expect(listBackups(t.backups)).toHaveLength(1);
    t.advance(HOUR);
    await t.watchdog.poll();
    expect(listBackups(t.backups).map((b) => b.kind)).toEqual(["daily", "daily"]);
  });

  it("keeps the last 7 daily backups as the days pass", async () => {
    const t = withDatabase();
    for (let day = 0; day < 10; day++) {
      await t.watchdog.poll();
      t.advance(24 * HOUR);
    }
    expect(listBackups(t.backups)).toHaveLength(7);
  });

  it("skips a missing database quietly", async () => {
    const t = setup({ dbFile: join(tempDir("data"), "state.db"), dir: join(tempDir("data"), "backups") });
    await t.watchdog.poll();
    expect(t.log.filter((l) => /backup/.test(l))).toEqual([]);
  });

  it("logs a failed backup and tries again an hour later", async () => {
    const data = tempDir("data");
    const dbFile = join(data, "state.db");
    writeFileSync(dbFile, "not a database");
    const t = setup({ dbFile, dir: join(data, "backups") });
    await t.watchdog.poll();
    await t.watchdog.poll();
    expect(t.log.filter((l) => /daily backup failed/.test(l))).toHaveLength(1);
    t.advance(BACKUP_RETRY_MS);
    await t.watchdog.poll();
    expect(t.log.filter((l) => /daily backup failed/.test(l))).toHaveLength(2);
  });
});

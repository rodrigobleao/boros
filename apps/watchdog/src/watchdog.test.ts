import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { HealthFacts, HealthResult } from "./health";
import type { CommandOutcome } from "./launchctl";
import { emptyStatus, loadStatus, RESTART_REQUEST_FILE, STATUS_FILE } from "./status";
import { tempDir } from "./test-support";
import { GAVE_UP_RETRY_MS, HEALTH_INTERVAL_MS, lastExit, RUNG_WAIT_MS, Watchdog } from "./watchdog";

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
function setup() {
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
  });
  const restarts = () => commands.filter((c) => c[0] !== "print");
  return {
    dir,
    watchdog,
    commands,
    restarts,
    notified,
    log,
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

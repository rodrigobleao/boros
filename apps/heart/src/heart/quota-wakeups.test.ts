import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Card } from "@boros/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { approve, newCard, report, setup, stopHeart, until } from "../../test/heart-setup";
import type { QuotaWakeup } from "../feast/wakeups";

afterEach(() => {
  vi.restoreAllMocks();
  stopHeart();
});

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const T0 = Date.parse("2026-12-05T13:30:00Z");

/**
 * A heart on an injected clock with one Ready card, APP-1. The runtime refuses the fang's turn for quota while
 * `refuse(turn)` returns a reset time (null: unknown); `ran` is how long a refused turn ran on the clock.
 */
function wakeupSetup(refuse: (n: number) => string | null | undefined, ran: (n: number) => number = () => 0) {
  let clock = T0;
  let refusals = 0;
  const t = setup(
    {
      respond: (opts) => (opts.level === "investigator" ? approve : report("done", { lessons: [] })),
      quota: (opts) => {
        if (opts.level !== "executor") return undefined;
        const resetsAt = refuse(refusals);
        if (resetsAt === undefined) return undefined;
        clock += ran(refusals);
        refusals++;
        return { resetsAt };
      },
      writes: { "src/a.ts": "a\n" },
    },
    undefined,
    { now: () => new Date(clock) },
  );
  t.backend.cards.set(
    "app/APP-1",
    Card.parse({ ...newCard("APP-1"), project: "app", status: "ready", createdAt: "2026-12-01T00:00:00Z" }),
  );
  const wakeup = (): QuotaWakeup | null => t.heart.wakeups.get("app", "APP-1");
  return {
    ...t,
    at: (ms: number) => new Date(clock + ms).toISOString(),
    advance: (ms: number) => {
      clock += ms;
    },
    now: () => clock,
    refusals: () => refusals,
    wakeup,
    /** Wait for the n-th refusal's wake-up to be stored and pending. */
    pending: (n: number) => until(() => refusals === n && wakeup()?.consumedAt === null),
    status: () => t.backend.cards.get("app/APP-1")?.status,
    running: () => t.heart.running.has("app/APP-1"),
    bite: () => t.heart.command("app", "bite", "APP-1"),
  };
}

/** A card a previous process ran: in progress with its lease, and a stored quota wake-up at `wakeAt`. */
function interrupted(t: ReturnType<typeof wakeupSetup>, wakeAt: string, parked = false) {
  t.backend.cards.set("app/APP-1", { ...(t.backend.cards.get("app/APP-1") as Card), status: "in_progress" });
  t.db.run(
    "INSERT INTO leases (project, card_id, scopes, started_at) VALUES (?, ?, ?, ?)",
    "app",
    "APP-1",
    "[]",
    t.at(-HOUR),
  );
  t.heart.wakeups.schedule({
    project: "app",
    card: "APP-1",
    runtime: "fake",
    window: "session",
    wakeAt,
    parked,
    attempts: 0,
    loops: 0,
  });
}

describe("persisted quota wake-ups (HEART-23)", () => {
  it("stores an absolute UTC wake time on a refusal and holds no timer longer than a tick", async () => {
    const timers: number[] = [];
    const real = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number) => {
      if (new Error().stack?.includes("parking")) timers.push(ms ?? 0);
      return real(fn, ms);
    }) as typeof setTimeout);
    const t = wakeupSetup((n) => (n === 0 ? new Date(T0 + 10 * MINUTE).toISOString() : undefined));
    await t.bite();
    await t.pending(1);
    expect(t.wakeup()?.wakeAt).toBe("2026-12-05T13:40:00.000Z");
    expect(timers.length).toBeGreaterThan(0);
    expect(Math.max(...timers)).toBeLessThanOrEqual(t.heart.tickMs);
    t.advance(10 * MINUTE);
    await t.heart.tick();
    await t.heart.idle();
    expect(t.status()).toBe("done");
    expect(t.wakeup()).toBeNull();
  });

  it("dispatches a card whose wake-up came due while the heart was down on the first tick after boot", async () => {
    const t = wakeupSetup(() => undefined);
    interrupted(t, t.at(-MINUTE));
    await t.heart.recover();
    // It keeps its status while it resumes (HEART-22).
    expect(t.status()).toBe("in_progress");
    await t.heart.tick();
    expect(t.running()).toBe(true);
    await t.heart.idle();
    expect(t.status()).toBe("done");
  });

  it("holds a card with a pending wake-up after a restart until wake_at, and says so in the status file", async () => {
    const t = wakeupSetup(() => undefined);
    interrupted(t, t.at(2 * HOUR));
    await t.heart.recover();
    await t.heart.tick();
    // It keeps its status while it waits to resume (HEART-22).
    expect(t.status()).toBe("in_progress");
    expect(t.running()).toBe(false);
    await t.heart.status.write(t.heart.projects.get("app"));
    const cards = readFileSync(join(t.heart.status.dir("app"), "cards.md"), "utf8");
    expect(cards).toContain(
      `APP-1 of app waits for the quota reset (fake, session window) until ${t.at(2 * HOUR)}`,
    );
    t.advance(2 * HOUR - 1);
    await t.heart.tick();
    expect(t.running()).toBe(false);
    t.advance(1);
    await t.heart.tick();
    expect(t.running()).toBe(true);
    await t.heart.idle();
    expect(t.status()).toBe("done");
  });

  it("reschedules a resumed turn refused at once with backoff and jitter, outside the loop count", async () => {
    const reset = new Date(T0 + 10 * MINUTE).toISOString();
    const t = wakeupSetup((n) => (n < 2 ? reset : undefined));
    await t.bite();
    await t.pending(1);
    t.advance(10 * MINUTE);
    await t.heart.tick();
    await t.pending(2);
    const w = t.wakeup();
    const wait = Date.parse(w?.wakeAt ?? "") - t.now();
    expect(w).toMatchObject({ attempts: 1, loops: 0 });
    // One minute of backoff, then up to a minute of jitter.
    expect(wait).toBeGreaterThanOrEqual(MINUTE);
    expect(wait).toBeLessThan(2 * MINUTE);
    t.advance(2 * MINUTE);
    await t.heart.tick();
    await t.heart.idle();
    expect(t.status()).toBe("done");
  });

  it("blocks the card with cause quota_loop after three resumes each refused within a minute", async () => {
    // Every refusal of a resumed turn comes 30 s into it.
    const t = wakeupSetup(
      () => null,
      (n) => (n === 0 ? 0 : 30_000),
    );
    t.settings.update({ feast: { quotaRetryMinutes: 1 } });
    await t.bite();
    for (let n = 1; n <= 3; n++) {
      await t.pending(n);
      expect(t.wakeup()?.loops).toBe(n - 1);
      t.advance(2 * MINUTE);
      await t.heart.tick();
    }
    await t.heart.idle();
    expect(t.refusals()).toBe(4);
    expect(t.status()).toBe("blocked");
    expect(t.heart.recovery.get("app", "APP-1")?.cause).toBe("quota_loop");
    expect(t.wakeup()).toBeNull();
  });

  it("parks a card whose quota resets more than a day away: lease released, out of the runner, held until wake_at", async () => {
    const reset = new Date(T0 + 30 * HOUR).toISOString();
    const t = wakeupSetup((n) => (n === 0 ? reset : undefined));
    await t.bite();
    await t.heart.idle();
    expect(t.running()).toBe(false);
    expect(t.db.all("SELECT * FROM leases WHERE card_id = 'APP-1'")).toEqual([]);
    expect(t.status()).toBe("ready");
    expect(t.wakeup()).toMatchObject({ parked: true, wakeAt: reset, consumedAt: null });
    t.advance(29 * HOUR);
    await t.heart.tick();
    expect(t.running()).toBe(false);
    t.advance(HOUR);
    await t.heart.tick();
    expect(t.running()).toBe(true);
    await t.heart.idle();
    expect(t.status()).toBe("done");
    expect(t.backend.prs.map((p) => p.branch)).toEqual(["feat/APP-1-card-app-1"]);
  });

  it("makes a parked card's wake-up due at once on boros resume", async () => {
    const t = wakeupSetup((n) => (n === 0 ? new Date(T0 + 30 * HOUR).toISOString() : undefined));
    await t.bite();
    await t.heart.idle();
    expect(await t.heart.resumeQuota("app")).toContain("Resumed APP-1");
    await t.heart.idle();
    expect(t.status()).toBe("done");
  });

  it("makes a parked card's wake-up due at once when a reading shows the window reset", async () => {
    const t = wakeupSetup((n) => (n === 0 ? new Date(T0 + 30 * HOUR).toISOString() : undefined));
    await t.bite();
    await t.heart.idle();
    t.heart.usage.onRateLimit("fake", {
      type: "rate_limit",
      window: "session",
      windowMinutes: 300,
      utilization: null,
      resetsAt: t.at(35 * HOUR),
      rejected: false,
      source: "test",
    });
    await until(() => t.running());
    await t.heart.idle();
    expect(t.status()).toBe("done");
  });

  it("reconciles leases nothing holds before dispatching on a tick later than twice its interval", async () => {
    const t = wakeupSetup(() => undefined);
    // One card per file: APP-9's lease alone keeps APP-1 from starting.
    t.settings.update({ scheduler: { sharedFileConcurrency: 1 } });
    // APP-9's run ended with no process left holding its lease.
    t.backend.cards.set(
      "app/APP-9",
      Card.parse({
        ...newCard("APP-9"),
        project: "app",
        status: "in_progress",
        createdAt: "2026-12-01T00:00:00Z",
      }),
    );
    t.db.run(
      "INSERT INTO leases (project, card_id, scopes, started_at) VALUES (?, ?, ?, ?)",
      "app",
      "APP-9",
      JSON.stringify([{ repo: "web", glob: "src/**" }]),
      t.at(-HOUR),
    );
    t.heart.rememberResume("app/APP-1");
    t.heart.lastTickAt = new Date(t.now());
    await t.heart.tick();
    expect(t.running()).toBe(false);
    t.advance(3 * t.heart.tickMs);
    await t.heart.tick();
    expect(t.running()).toBe(true);
    expect(t.db.all("SELECT * FROM leases WHERE card_id = 'APP-9'")).toEqual([]);
    await t.heart.idle();
  });
});

describe("the window a resumed card reports as restored (boros#1699)", () => {
  /** APP-1's fang is refused for the windows in `refusals`, one per turn in order, then accepted. */
  function refusedOn(refusals: ("session" | "weekly")[]) {
    let clock = T0;
    let turns = 0;
    const t = setup(
      {
        respond: (opts) => (opts.level === "investigator" ? approve : report("done", { lessons: [] })),
        quota: (opts) => {
          if (opts.level !== "executor" || turns >= refusals.length) return undefined;
          const window = refusals[turns++];
          return { resetsAt: new Date(clock + 10 * MINUTE).toISOString(), window };
        },
        writes: { "src/a.ts": "a\n" },
      },
      undefined,
      { now: () => new Date(clock) },
    );
    t.backend.cards.set(
      "app/APP-1",
      Card.parse({ ...newCard("APP-1"), project: "app", status: "ready", createdAt: "2026-12-01T00:00:00Z" }),
    );
    return {
      ...t,
      turns: () => turns,
      advance: (ms: number) => {
        clock += ms;
      },
    };
  }

  it("reports the window of the last refusal, not the first pause's", async () => {
    const t = refusedOn(["session", "weekly"]);
    const restored = vi.spyOn(t.heart, "quotaRestored");
    await t.heart.command("app", "bite", "APP-1");
    await until(() => t.turns() === 1 && t.heart.wakeups.get("app", "APP-1")?.consumedAt === null);
    t.advance(10 * MINUTE);
    await t.heart.tick();
    await until(() => t.turns() === 2 && t.heart.wakeups.get("app", "APP-1")?.consumedAt === null);
    // The second refusal came at once, so its wake-up waits a minute of backoff past the reset.
    t.advance(12 * MINUTE);
    await t.heart.tick();
    await t.heart.idle();
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
    expect(restored).toHaveBeenCalledTimes(1);
    expect(restored.mock.calls[0]?.[1]).toBe("weekly");
  });
});

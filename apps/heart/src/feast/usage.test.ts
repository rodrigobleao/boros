import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { RuntimeId } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { Hub } from "../core/hub";
import { Db } from "../db/database";
import { MIGRATIONS } from "../db/migrations";
import { rateLimitEvent } from "../runtimes/claude";
import { rateLimits } from "../runtimes/codex";
import type { AgentEvent } from "../runtimes/types";
import { UsageTracker, windowText } from "./usage";

type RateLimit = Extract<AgentEvent, { type: "rate_limit" }>;

const NOW = Date.parse("2026-12-05T13:30:00Z");
const MIN = 60_000;

/** A tracker on a clock the test moves, with the plan the user set and the limit changes it reported. */
function setup(db = new Db(":memory:")) {
  let at = NOW;
  let plan = "max-5x";
  const changes: string[] = [];
  const usage = new UsageTracker(
    db,
    new Hub(),
    () => {},
    () => new Date(at),
    () => plan,
  );
  usage.onLimitsChanged((runtime, why) => changes.push(`${runtime}: ${why}`));
  return {
    db,
    usage,
    changes,
    advance: (minutes: number) => {
      at += minutes * MIN;
    },
    setPlan: (p: string) => {
      plan = p;
    },
  };
}

const iso = (ms: number) => new Date(ms).toISOString();

function reading(over: Partial<RateLimit> = {}): RateLimit {
  return {
    type: "rate_limit",
    window: "session",
    windowMinutes: 300,
    utilization: 0.42,
    resetsAt: iso(NOW + 120 * MIN),
    rejected: false,
    source: "rate_limit_event",
    ...over,
  };
}

describe("utilisation from every source", () => {
  it("is the same fraction whether the runtime reports a fraction or a percentage", () => {
    const resetsAt = Math.floor((NOW + 120 * MIN) / 1000);
    const recorded: Array<[RuntimeId, RateLimit | undefined]> = [
      [
        "claude",
        rateLimitEvent({ status: "allowed", rateLimitType: "five_hour", resetsAt, utilization: 0.42 })[0],
      ],
      [
        "fake",
        rateLimitEvent({ status: "allowed", rateLimitType: "five_hour", resetsAt, utilization: 42 })[0],
      ],
      [
        "codex",
        rateLimits(
          { rate_limits: { primary: { used_percent: 42, window_minutes: 300, resets_at: resetsAt } } },
          NOW,
        )[0],
      ],
    ];
    const t = setup();
    for (const [runtime, e] of recorded) {
      expect(e?.utilization).toBe(0.42);
      if (e) t.usage.onRateLimit(runtime, e);
      expect(t.usage.get(runtime).session.usedPct).toBe(42);
    }
  });

  it("records where each window's reading came from", () => {
    const t = setup();
    t.usage.onRateLimit("claude", reading({ source: "rate_limit_event" }));
    t.usage.onRateLimit("claude", reading({ window: "weekly", windowMinutes: 10080, source: "refusal" }));
    expect(t.usage.get("claude").session.source).toBe("rate_limit_event");
    expect(t.usage.get("claude").weekly.source).toBe("refusal");
    expect(t.db.get("SELECT session_source, weekly_source FROM usage ORDER BY rowid DESC LIMIT 1")).toEqual({
      session_source: "rate_limit_event",
      weekly_source: "refusal",
    });
  });

  it("migrates stored rows above 1 as percentages and keeps fractions", () => {
    const file = join(tempDir("usage-migration"), "state.db");
    const old = new DatabaseSync(file);
    old.exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
    for (const m of MIGRATIONS.filter((m) => m.version < 17)) {
      old.exec(m.sql);
      old.prepare("INSERT INTO schema_migrations VALUES (?, '')").run(m.version);
    }
    const insert = old.prepare(
      "INSERT INTO usage (at, runtime, session_pct, session_resets_at, weekly_pct, weekly_resets_at, source) VALUES (?, ?, ?, ?, ?, ?, 'runtime')",
    );
    insert.run(iso(NOW - 2 * MIN), "claude", 0.42, iso(NOW + 60 * MIN), 0.1, iso(NOW + 3 * 24 * 60 * MIN));
    insert.run(iso(NOW - MIN), "codex", 95, iso(NOW + 60 * MIN), 30, iso(NOW + 3 * 24 * 60 * MIN));
    old.close();

    const t = setup(new Db(file));
    expect(t.usage.get("claude").session.usedPct).toBe(42);
    expect(t.usage.get("claude").weekly.usedPct).toBe(10);
    expect(t.usage.get("codex").session.usedPct).toBe(95);
    expect(t.usage.get("codex").weekly.usedPct).toBe(30);
    expect(t.usage.get("codex").session.readAt).toBe(iso(NOW - MIN));
    t.db.close();
  });
});

describe("a reading with no newer one", () => {
  it("is unknown since its reset time once that passed", () => {
    const t = setup();
    t.usage.onRateLimit("claude", reading({ resetsAt: iso(NOW + 30 * MIN) }));
    t.advance(29);
    expect(t.usage.get("claude").session.usedPct).toBe(42);
    t.advance(1);
    const w = t.usage.get("claude").session;
    expect(w).toMatchObject({ usedPct: null, unknownSince: iso(NOW + 30 * MIN) });
    expect(windowText(w)).toBe(`unknown since ${iso(NOW + 30 * MIN)}`);
  });

  it("is unknown once it is older than its window, for the weekly window too", () => {
    const t = setup();
    // No reset time it could expire at: only its age tells.
    t.usage.onRateLimit("claude", reading({ window: "weekly", windowMinutes: 10080, resetsAt: null }));
    t.advance(10079);
    expect(t.usage.get("claude").weekly.usedPct).toBe(42);
    t.advance(1);
    expect(t.usage.get("claude").weekly).toMatchObject({
      usedPct: null,
      unknownSince: iso(NOW + 10080 * MIN),
    });
  });

  it("is known again with the next reading", () => {
    const t = setup();
    t.usage.onRateLimit("claude", reading({ resetsAt: iso(NOW + 30 * MIN) }));
    t.advance(40);
    t.usage.onRateLimit("claude", reading({ utilization: 0.05, resetsAt: iso(NOW + 300 * MIN) }));
    expect(t.usage.get("claude").session).toMatchObject({ usedPct: 5, unknownSince: null });
    expect(t.changes).toEqual([]);
  });

  it("stays expired across a restart of the heart", () => {
    const t = setup();
    t.usage.onRateLimit("claude", reading({ resetsAt: iso(NOW + 30 * MIN) }));
    const after = new UsageTracker(
      t.db,
      new Hub(),
      () => {},
      () => new Date(NOW + 31 * MIN),
      () => "max-5x",
    );
    expect(after.get("claude").session).toMatchObject({ usedPct: null, unknownSince: iso(NOW + 30 * MIN) });
  });
});

describe("a change of plan or limits", () => {
  it("clears the runtime's readings when use drops without a reset", () => {
    const t = setup();
    t.usage.onRateLimit("claude", reading({ utilization: 0.8 }));
    t.usage.onRateLimit("claude", reading({ window: "weekly", windowMinutes: 10080, utilization: 0.5 }));
    t.usage.onRateLimit("claude", reading({ utilization: 0.2 }));
    expect(t.changes).toEqual(["claude: the session window read 80% then 20% without a reset"]);
    // The new reading counts; the weekly one, from the old limits, is gone.
    expect(t.usage.get("claude").session.usedPct).toBe(20);
    expect(t.usage.get("claude").weekly.usedPct).toBeNull();
  });

  it("is not a drop when the window reset, or use only grows", () => {
    const t = setup();
    t.usage.onRateLimit("claude", reading({ utilization: 0.8 }));
    t.usage.onRateLimit("claude", reading({ utilization: 0.9 }));
    t.usage.onRateLimit("claude", reading({ utilization: 0.1, resetsAt: iso(NOW + 420 * MIN) }));
    expect(t.changes).toEqual([]);
  });

  it("clears the readings when the runtime accepts work while stored as used up", () => {
    const t = setup();
    t.usage.onRateLimit("claude", reading({ utilization: 1, rejected: true, source: "refusal" }));
    t.advance(5);
    t.usage.restored("claude", "session", new Date(NOW + MIN));
    expect(t.changes).toEqual([
      "claude: claude accepted work while its session window was stored as used up",
    ]);
    expect(t.usage.get("claude").session.usedPct).toBeNull();
  });

  it("only forgets the old reading when it is not used up", () => {
    const t = setup();
    t.usage.onRateLimit("claude", reading({ utilization: 0.97 }));
    t.advance(5);
    t.usage.restored("claude", "session", new Date(NOW + MIN));
    expect(t.changes).toEqual([]);
    expect(t.usage.get("claude").session.usedPct).toBeNull();
  });

  it("clears the readings when the plan changes in Settings, and only remembers the first plan", () => {
    const t = setup();
    t.usage.onRateLimit("claude", reading());
    expect(t.changes).toEqual([]);
    t.setPlan("max-20x");
    expect(t.usage.get("claude").session.usedPct).toBeNull();
    expect(t.changes).toEqual(["claude: the plan changed in Settings from max-5x to max-20x"]);
    t.usage.followPlan("claude");
    expect(t.changes).toHaveLength(1);
  });
});

describe("an event without utilization", () => {
  const known = () => {
    const t = setup();
    t.usage.onRateLimit("claude", reading({ utilization: 0.42, source: "quota_reader" }));
    t.advance(10);
    return t;
  };
  const blank = (over: Partial<RateLimit> = {}) => reading({ utilization: null, ...over });

  it("keeps the known reading of the same window", () => {
    const t = known();
    t.usage.onRateLimit("claude", blank({ resetsAt: iso(NOW + 122 * MIN) }));
    expect(t.usage.get("claude").session).toMatchObject({
      usedPct: 42,
      source: "quota_reader",
      readAt: iso(NOW),
    });
  });

  it("reads unknown when its reset time starts a new window", () => {
    const t = known();
    t.usage.onRateLimit("claude", blank({ resetsAt: iso(NOW + 420 * MIN) }));
    expect(t.usage.get("claude").session).toMatchObject({
      usedPct: null,
      resetsAt: iso(NOW + 420 * MIN),
      source: "rate_limit_event",
    });
  });

  it("is a refusal that replaces the known reading and is recorded", () => {
    const t = known();
    const mark = t.usage.refusalMark();
    t.usage.onRateLimit("claude", blank({ rejected: true }));
    expect(t.usage.refusalSince(mark)).toEqual({
      runtime: "claude",
      window: "session",
      resetsAt: iso(NOW + 120 * MIN),
    });
    expect(t.usage.rateLimitedRecently()).toBe(true);
    expect(t.usage.get("claude").session).toMatchObject({ usedPct: null, readAt: iso(NOW + 10 * MIN) });
  });

  it("does not stop a real utilization from replacing the known reading", () => {
    const t = known();
    t.usage.onRateLimit("claude", reading({ utilization: 0.55 }));
    expect(t.usage.get("claude").session).toMatchObject({ usedPct: 55, source: "rate_limit_event" });
  });

  it("never reads as a drop or a change of limits", () => {
    const t = known();
    t.usage.onRateLimit(
      "claude",
      reading({ window: "weekly", windowMinutes: 10080, utilization: 0.3, source: "quota_reader" }),
    );
    t.usage.onRateLimit("claude", blank());
    t.usage.onRateLimit("claude", blank({ window: "weekly", windowMinutes: 10080 }));
    expect(t.changes).toEqual([]);
    expect(t.usage.get("claude").session.usedPct).toBe(42);
    expect(t.usage.get("claude").weekly.usedPct).toBe(30);
  });

  it("does not keep a reading that expired", () => {
    const t = setup();
    t.usage.onRateLimit("claude", reading({ resetsAt: iso(NOW + 30 * MIN), source: "quota_reader" }));
    t.advance(31);
    t.usage.onRateLimit("claude", blank({ resetsAt: iso(NOW + 32 * MIN) }));
    expect(t.usage.get("claude").session).toMatchObject({ usedPct: null, source: "rate_limit_event" });
  });
});

describe("a quota reader read while it matters (boros#1349)", () => {
  const fresh = async () => ({
    session: { usedPct: 4, windowMinutes: 300, resetsAt: iso(NOW + 300 * MIN) },
    weekly: null,
  });
  const failing = async (): Promise<never> => {
    throw new Error("codex app-server did not answer in 20000 ms");
  };

  it("reads again a reading younger than the max age once its window reset", async () => {
    const t = setup();
    t.usage.onRateLimit("codex", reading({ utilization: 1, resetsAt: iso(NOW + 2 * MIN) }));
    t.advance(1);
    expect(t.usage.readDue("codex", 5 * MIN)).toBe(false);
    t.advance(2);
    expect(t.usage.readDue("codex", 5 * MIN)).toBe(true);
    expect(await t.usage.refresh("codex", fresh, () => {}, 5 * MIN)).toBe(true);
    expect(t.usage.get("codex").session.usedPct).toBe(4);
    expect(t.usage.readDue("codex", 5 * MIN)).toBe(false);
  });

  it("does not read on every tick a window that expired before the reader's last try", async () => {
    const t = setup();
    t.usage.onRateLimit("codex", reading({ utilization: 1, resetsAt: iso(NOW + 2 * MIN) }));
    t.advance(3);
    await t.usage.refresh("codex", failing, () => {}, 5 * MIN);
    t.advance(1);
    expect(t.usage.expiredSinceRead("codex")).toBe(false);
    expect(t.usage.readDue("codex", 5 * MIN)).toBe(false);
  });

  it("keeps the reader's last failure with its cause and time until a read succeeds", async () => {
    const t = setup();
    t.usage.onRateLimit("codex", reading({ utilization: 0.5 }));
    await t.usage.refresh("codex", failing, () => {});
    expect(t.usage.readerFailure("codex")).toEqual({
      runtime: "codex",
      cause: "codex app-server did not answer in 20000 ms",
      at: iso(NOW),
    });
    expect(t.usage.get("codex").session.usedPct).toBe(50);
    t.advance(1);
    await t.usage.refresh("codex", fresh, () => {});
    expect(t.usage.readerFailure("codex")).toBeNull();
  });

  it("reads again after joining a read that began before the window reset and answered with the old window", async () => {
    const t = setup();
    const resetsAt = iso(NOW + 2 * MIN);
    t.usage.onRateLimit("codex", reading({ utilization: 1, resetsAt, source: "quota_reader" }));
    t.advance(1);
    // A read starts a minute before the reset, and its answer, still the old window, comes only after it.
    const gate: { answer?: () => void } = {};
    let reads = 0;
    const reader = (): ReturnType<typeof fresh> => {
      reads++;
      if (reads > 1) return fresh();
      return new Promise((resolve) => {
        gate.answer = () =>
          resolve({ session: { usedPct: 100, windowMinutes: 300, resetsAt }, weekly: null });
      });
    };
    const early = t.usage.refresh("codex", reader, () => {});
    t.advance(2);
    const afterReset = t.usage.refresh("codex", reader, () => {}, 5 * MIN);
    expect(reads).toBe(1);
    gate.answer?.();
    await early;
    expect(await afterReset).toBe(true);
    expect(reads).toBe(2);
    expect(t.usage.get("codex").session).toMatchObject({ usedPct: 4, unknownSince: null });
  });

  it("makes every caller that joined a read begun before the reset wait for the read after it", async () => {
    const t = setup();
    const resetsAt = iso(NOW + 2 * MIN);
    t.usage.onRateLimit("codex", reading({ utilization: 1, resetsAt, source: "quota_reader" }));
    t.advance(1);
    const gates: Array<() => void> = [];
    let reads = 0;
    const reader = (): ReturnType<typeof fresh> => {
      reads++;
      const old = reads === 1;
      return new Promise((resolve) => {
        gates.push(() =>
          old
            ? resolve({ session: { usedPct: 100, windowMinutes: 300, resetsAt }, weekly: null })
            : resolve(fresh()),
        );
      });
    };
    const early = t.usage.refresh("codex", reader, () => {});
    t.advance(2);
    // The tick's read and a before-start read both join the read that began before the reset.
    const tick = t.usage.refresh("codex", reader, () => {}, 5 * MIN);
    let startAnswered = false;
    const beforeStart = t.usage
      .refresh("codex", reader, () => {}, 5 * MIN)
      .then((changed) => {
        startAnswered = true;
        return changed;
      });
    gates[0]?.();
    await early;
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(reads).toBe(2);
    expect(startAnswered).toBe(false);
    gates[1]?.();
    expect(await tick).toBe(true);
    expect(await beforeStart).toBe(true);
    expect(reads).toBe(2);
    expect(t.usage.get("codex").session).toMatchObject({ usedPct: 4, unknownSince: null });
  });

  it("joins a read that began after the reset without reading a second time", async () => {
    const t = setup();
    t.usage.onRateLimit("codex", reading({ utilization: 1, resetsAt: iso(NOW + 2 * MIN) }));
    t.advance(3);
    const gate: { answer?: () => void } = {};
    let reads = 0;
    const reader = (): ReturnType<typeof fresh> => {
      reads++;
      return new Promise((resolve) => {
        gate.answer = () => resolve(fresh());
      });
    };
    const first = t.usage.refresh("codex", reader, () => {}, 5 * MIN);
    const joined = t.usage.refresh("codex", reader, () => {}, 5 * MIN);
    gate.answer?.();
    expect(await first).toBe(true);
    expect(await joined).toBe(true);
    expect(reads).toBe(1);
  });

  it("takes a reading's age from when its windows were read, not from when a window's use was cleared", async () => {
    const t = setup();
    t.usage.onRateLimit("codex", reading({ utilization: 0.5 }));
    t.advance(10);
    // What a reset boros consumed, or the user's resume, does: the snapshot's own time moves to now.
    expect(t.usage.forget("codex", "session")).toBe(true);
    expect(t.usage.lastReadingAt("codex")).toBe(iso(NOW));
    expect(t.usage.readDue("codex", 5 * MIN)).toBe(true);
  });
});

describe("reset listeners", () => {
  it("tells them a retry after a refusal right after a reset is a retry, not a reset", () => {
    const t = setup();
    const told: string[] = [];
    t.usage.onReset((runtime, window, cause) => told.push(`${runtime}/${window}/${cause}`));
    t.usage.onRateLimit("codex", reading());
    // The next window's reading: the old one reset.
    t.usage.onRateLimit("codex", reading({ resetsAt: iso(NOW + 420 * MIN) }));
    expect(told).toEqual(["codex/session/reset"]);
    // The provider lags behind its own reset and refuses: nothing pauses, the retry comes later.
    t.usage.onRateLimit("codex", reading({ rejected: true, utilization: null, resetsAt: null }));
    t.advance(2);
    t.usage.checkResets();
    expect(told).toEqual(["codex/session/reset", "codex/session/retry"]);
  });
});

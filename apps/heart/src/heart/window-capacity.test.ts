import { Card } from "@boros/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { approve, newCard, report, setup, stopHeart, until } from "../../test/heart-setup";
import type { QuotaWakeup } from "../feast/wakeups";
import { UsageLedger } from "../usage/ledger";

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

describe("reset at a stored resetsAt (HEART-53)", () => {
  it("resumes a parked card on the tick that passes the stored reset time, once, with no wait for wake_at", async () => {
    const t = wakeupSetup((n) => (n === 0 ? new Date(T0 + 30 * HOUR).toISOString() : undefined));
    await t.bite();
    await t.heart.idle();
    expect(t.wakeup()).toMatchObject({ parked: true, consumedAt: null });
    // The window boros consumed: a call of the runtime inside it, and a reading with its reset time.
    new UsageLedger({ db: t.db, now: () => new Date(t.now()) }).record(
      {
        sessionId: "s",
        runtime: "fake",
        requestModel: "m",
        requestEffort: null,
        project: "app",
        cardId: "APP-1",
        phase: "implement",
        role: "fang",
      },
      {
        inputTokens: 1,
        outputTokens: 1,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
        cacheCreation1hInputTokens: 0,
        reasoningOutputTokens: null,
        webSearchRequests: 0,
        provider: "fake",
        responseModel: "m",
        latencyMs: 1,
      },
    );
    const resetsAt = new Date(T0 + 2 * HOUR).toISOString();
    t.heart.usage.onRateLimit("fake", {
      type: "rate_limit",
      window: "session",
      windowMinutes: 300,
      utilization: 0.5,
      resetsAt,
      rejected: false,
      source: "rate_limit_event",
    });
    t.advance(HOUR);
    await t.heart.tick();
    expect(t.running()).toBe(false);
    t.advance(HOUR + MINUTE);
    await t.heart.tick();
    await t.heart.tick();
    await t.heart.idle();
    expect(t.status()).toBe("done");
    expect(t.db.kvGet(`usage.fake.session.${resetsAt}.reset`)).toBe("1");
    expect(t.wakeup()).toBeNull();
  });
});

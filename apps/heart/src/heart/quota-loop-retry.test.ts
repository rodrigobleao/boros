import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, newCard, setup, stopHeart } from "../../test/heart-setup";

afterEach(stopHeart);

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = Date.parse("2026-12-11T10:00:00.000Z");
const WAKE = "Waiting on a human (HEART-155)";

/** A heart on a clock the test moves, with APP-1 blocked the way a quota loop blocks it. */
async function blockedByQuota() {
  let clock = new Date(START);
  const heard: string[] = [];
  const t = setup(
    {
      respond: (opts, text) => {
        if (opts.level !== "planner") return approve;
        if (text.includes(WAKE)) heard.push(text);
        return "ok";
      },
    },
    undefined,
    { now: () => clock },
  );
  const project = t.heart.projects.get("app");
  await t.backend.createCard(
    project,
    Card.parse({
      ...newCard("APP-1"),
      project: "app",
      createdAt: "2026-12-11T00:00:00Z",
      status: "blocked",
    }),
  );
  await t.heart.cards(project);
  const later = async (ms: number) => {
    clock = new Date(clock.getTime() + ms);
    await t.heart.tick();
    await t.heart.autopilot.settled();
  };
  /** The window's reading after a refusal: its reset as the provider told it. */
  const reading = (resetsAt: string | null) =>
    t.db.run(
      "INSERT INTO usage (at, runtime, session_resets_at, weekly_resets_at, source) VALUES (?, 'claude', ?, NULL, 'runtime')",
      clock.toISOString(),
      resetsAt,
    );
  /** The run's last quota wake-up (consumed by its resume), then the stop that follows the loop. */
  const stop = () => {
    t.heart.wakeups.schedule({
      project: "app",
      card: "APP-1",
      runtime: "claude",
      window: "session",
      wakeAt: clock.toISOString(),
      parked: false,
      attempts: 0,
      loops: 2,
    });
    const plan = t.heart.recovery.plan("app", "APP-1", "quota_loop");
    t.heart.recovery.record("app", "APP-1", "quota_loop", "refused for quota again", plan);
    return plan;
  };
  const status = () => t.backend.cards.get("app/APP-1")?.status;
  return { ...t, heard, later, reading, stop, status, now: () => clock };
}

describe("a card blocked for quota_loop is retried by itself after the window resets (FIX-261)", () => {
  it("puts the card back in Ready on its branch once the clock passes a known reset", async () => {
    const t = await blockedByQuota();
    const reset = new Date(START + 2 * HOUR).toISOString();
    t.reading(reset);
    const plan = t.stop();
    expect(plan).toMatchObject({ kind: "retry", dueAt: new Date(START + 2 * HOUR + MINUTE).toISOString() });
    await t.later(HOUR);
    expect(t.status()).toBe("blocked");
    await t.later(HOUR + MINUTE);
    await t.heart.idle();
    expect(t.status()).toBe("ready");
    expect(t.heart.recovery.pending("app", "APP-1")).toBe(false);
  });

  it("retries after feast.quotaRetryMinutes when the reset is unknown", async () => {
    const t = await blockedByQuota();
    t.settings.update({ feast: { quotaRetryMinutes: 20 } });
    t.reading(null);
    const plan = t.stop();
    expect(plan).toMatchObject({ kind: "retry", dueAt: new Date(START + 20 * MINUTE).toISOString() });
    await t.later(19 * MINUTE);
    expect(t.status()).toBe("blocked");
    await t.later(2 * MINUTE);
    await t.heart.idle();
    expect(t.status()).toBe("ready");
  });

  it("waits for the next reset when the retry is refused again, and retries once per reset", async () => {
    const t = await blockedByQuota();
    t.settings.update({ feast: { quotaRetryMinutes: 600 } });
    const first = new Date(START + HOUR).toISOString();
    t.reading(first);
    t.stop();
    await t.later(HOUR + MINUTE);
    await t.heart.idle();
    expect(t.status()).toBe("ready");
    // The retry is refused again: the window still shows the reset it had, which is past, so it counts as unknown.
    await t.heart.setCardStatus(
      t.heart.projects.get("app"),
      t.backend.cards.get("app/APP-1") as Card,
      "blocked",
    );
    const stale = t.stop();
    expect(stale).toMatchObject({
      kind: "retry",
      dueAt: new Date(t.now().getTime() + 600 * MINUTE).toISOString(),
    });
    // A new reading carries the next reset: the card is retried for it, once.
    const next = new Date(t.now().getTime() + 5 * HOUR).toISOString();
    t.reading(next);
    const plan = t.stop();
    expect(plan).toMatchObject({ kind: "retry", dueAt: new Date(Date.parse(next) + MINUTE).toISOString() });
    await t.later(4 * HOUR);
    expect(t.status()).toBe("blocked");
    await t.later(HOUR + MINUTE);
    await t.heart.idle();
    expect(t.status()).toBe("ready");
    expect(t.heart.recovery.pending("app", "APP-1")).toBe(false);
  });

  it("is not reported as waiting on a human while its automatic retry is pending", async () => {
    const t = await blockedByQuota();
    t.settings.update({ feast: { quotaRetryMinutes: 600 } });
    t.reading(null);
    t.stop();
    await t.later(0);
    await t.later(60 * MINUTE);
    await t.heart.idle();
    expect(t.heard).toEqual([]);
    expect(t.status()).toBe("blocked");
    expect(t.heart.recovery.pending("app", "APP-1")).toBe(true);
  });
});

import { afterEach, describe, expect, it } from "vitest";
import { approve, createCards, newCard, report, setup, stopHeart, until } from "../../test/heart-setup";
import { quotaRefusal } from "../runtimes/claude";
import type { StartOptions } from "../runtimes/types";

afterEach(stopHeart);

/** Claude's refusal as it came on 2026-12-12, and 13:30 in Fortaleza (UTC-3), when its session window reset. */
const REFUSAL = "You've hit your 5-hour limit · resets 1:30pm (America/Fortaleza)";
const RESET = Date.parse("2026-12-12T16:30:00Z");
const IMPLEMENT = "Implement this card now. Finish with the boros-report block.";
const MINUTE = 60_000;

/**
 * One card APP-1 on a heart whose clock the test moves. `refuse` decides which turns the runtime refuses and with
 * which reset time; the fang's messages are kept in `heard`.
 */
function boundarySetup(
  clock: { at: number },
  refuse: (opts: StartOptions) => { resetsAt: string | null } | undefined,
) {
  const heard: string[] = [];
  const t = setup(
    {
      respond: (opts, text) => {
        if (opts.level === "planner")
          return `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard("APP-1")] })}\n\`\`\``;
        if (opts.level === "investigator") return approve;
        heard.push(text);
        return report("done", { lessons: [] });
      },
      quota: (opts) => refuse(opts),
      // The fake times its readings on the test's clock, not the machine's: a reading from the real clock moved the
      // stored reset time and announced a reset before the test did (FIX-263).
      clock: () => clock.at,
      writes: { "src/a.ts": "a\n" },
    },
    undefined,
    { now: () => new Date(clock.at) },
  );
  /** The stored reading of the session window before the reset: nearly used up, resetting at 13:30. */
  const readBeforeReset = () =>
    t.heart.usage.onRateLimit("fake", {
      type: "rate_limit",
      window: "session",
      windowMinutes: 300,
      utilization: 0.95,
      resetsAt: new Date(RESET).toISOString(),
      rejected: false,
      source: "test",
    });
  /** The first reading of the window after its reset at 13:30: usage.reset. */
  const newWindow = () =>
    t.heart.usage.onRateLimit("fake", {
      type: "rate_limit",
      window: "session",
      windowMinutes: 300,
      utilization: 0,
      resetsAt: new Date(RESET + 300 * MINUTE).toISOString(),
      rejected: false,
      source: "test",
    });
  const wakeup = () => t.heart.wakeups.get("app", "APP-1");
  /** Wait for the card's stored wake-up, move the clock past it and tick: the card sends its message again. */
  const resume = async (minutes: number) => {
    await until(() => wakeup()?.consumedAt === null || t.backend.cards.get("app/APP-1")?.status === "done");
    clock.at += minutes * MINUTE;
    await t.heart.tick();
  };
  /** The wake-up times stored from now on (ms), as the card's pauses schedule them. */
  const scheduled = () => {
    const times: number[] = [];
    const schedule = t.heart.wakeups.schedule.bind(t.heart.wakeups);
    t.heart.wakeups.schedule = (w) => {
      times.push(Date.parse(w.wakeAt));
      return schedule(w);
    };
    return times;
  };
  const notes = (event: string) => t.heart.notifier.list().filter((n) => n.event === event);
  return { ...t, heard, readBeforeReset, newWindow, wakeup, resume, notes, scheduled };
}

/** The reset time Claude's adapter reads from the refusal at the heart's clock. */
const adapterReset = (clock: { at: number }) => ({
  resetsAt: quotaRefusal(REFUSAL, new Date(clock.at))?.resetsAt ?? null,
});

describe("a quota refusal at the moment the window resets (FIX-253)", () => {
  it("2026-12-12 13:30:00 to 13:31:43 Fortaleza: no day-long pause, the card continues and no refusal reaches the fang as a review", async () => {
    const clock = { at: RESET - 30 * MINUTE };
    let fangRefusals = 1;
    let reviewRefusals = 2;
    const t = boundarySetup(clock, (opts) => {
      if (opts.level === "executor" && fangRefusals-- > 0) return adapterReset(clock);
      if (opts.level === "investigator" && reviewRefusals-- > 0) return adapterReset(clock);
      return undefined;
    });
    await createCards(t.heart, []);
    t.readBeforeReset(); // after the head's own turn, which reads the window too
    t.heart.economy.setEat("app", "eating", null);
    clock.at = RESET + 103_000; // 13:31:43
    await t.heart.command("app", "bite", "APP-1");
    await until(() => t.wakeup() !== null);
    // Retried a minute later, never at 13:30 tomorrow.
    expect(Date.parse(t.wakeup()?.wakeAt ?? "") - clock.at).toBeLessThanOrEqual(2 * MINUTE);
    await t.resume(4);
    // The reviewer is refused twice at the same boundary: it waits and reviews again.
    await t.resume(4);
    await t.resume(4);
    await t.heart.idle();
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
    expect(t.heard).toEqual([IMPLEMENT]);
    expect(t.notes("eat.paused")).toEqual([]);
    expect(t.notes("card.handoff").filter((n) => n.title.includes("parked"))).toEqual([]);
  });

  it("retries a refusal right after a usage.reset a minute later, before any pause", async () => {
    // Long past the clock-time grace, and with no reset time to read: only the usage.reset tells.
    const clock = { at: RESET - 30 * MINUTE };
    let refusals = 1;
    const t = boundarySetup(clock, (opts) =>
      opts.level === "executor" && refusals-- > 0 ? { resetsAt: null } : undefined,
    );
    t.settings.update({ feast: { quotaRetryMinutes: 15 } });
    await createCards(t.heart, []);
    t.readBeforeReset(); // after the head's own turn, which reads the window too
    t.heart.economy.setEat("app", "eating", null);
    clock.at = RESET + 40 * MINUTE;
    t.newWindow();
    expect(t.notes("usage.reset").length).toBeGreaterThan(0);
    clock.at += 30_000;
    await t.heart.command("app", "bite", "APP-1");
    await until(() => t.wakeup()?.consumedAt === null);
    await t.heart.tick();
    expect(t.heart.economy.eatState("app").state).toBe("eating");
    // Two minutes on, well before the 15-minute retry: the card has sent its message again.
    clock.at += 2 * MINUTE;
    await t.heart.tick();
    await t.heart.idle();
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
    expect(t.heard).toEqual([IMPLEMENT]);
    expect(t.notes("eat.paused")).toEqual([]);
  });

  it("pauses as usual for a second refusal after the retry that followed a usage.reset", async () => {
    const clock = { at: RESET + 40 * MINUTE };
    let refusals = 2;
    const t = boundarySetup(clock, (opts) =>
      opts.level === "executor" && refusals-- > 0 ? { resetsAt: null } : undefined,
    );
    t.settings.update({ feast: { quotaRetryMinutes: 15 } });
    await createCards(t.heart, []);
    t.readBeforeReset(); // after the head's own turn, which reads the window too
    t.newWindow();
    clock.at += 30_000;
    await t.heart.command("app", "bite", "APP-1");
    await until(() => t.wakeup()?.consumedAt === null);
    clock.at += 2 * MINUTE;
    await t.heart.tick();
    // The retry is refused again: the card waits for the next try, not another short one.
    await until(() => refusals === 0 && t.wakeup()?.consumedAt === null);
    clock.at += 2 * MINUTE;
    await t.heart.tick();
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("in_progress");
    expect(Date.parse(t.wakeup()?.wakeAt ?? "") - clock.at).toBeGreaterThan(5 * MINUTE);
  });

  it("probes a card paused for quota every quotaRetryMinutes even when its reset time is known, and resumes it when a probe succeeds", async () => {
    const clock = { at: RESET };
    let refusals = 1;
    const resetsAt = new Date(RESET + 3 * 3_600_000).toISOString();
    const t = boundarySetup(clock, (opts) =>
      opts.level === "executor" && refusals-- > 0 ? { resetsAt } : undefined,
    );
    t.settings.update({ feast: { quotaRetryMinutes: 15 } });
    await createCards(t.heart, []);
    await t.heart.command("app", "bite", "APP-1");
    await until(() => t.wakeup() !== null);
    expect(Date.parse(t.wakeup()?.wakeAt ?? "")).toBe(clock.at + 15 * MINUTE);
    await t.resume(16);
    await t.heart.idle();
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
    expect(t.heard).toEqual([IMPLEMENT]);
  });
});

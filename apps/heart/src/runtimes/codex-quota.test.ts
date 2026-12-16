import { describe, expect, it, vi } from "vitest";
import { CodexQuota, usageRefusal } from "./codex-quota";
import type { QuotaReading } from "./types";

describe("Codex usage refusals", () => {
  const message = "You’ve hit your usage limit. Upgrade to Pro or try again later.";
  it("recognizes terminal errors without treating quoted text or transient errors as quota", () => {
    expect(usageRefusal({ type: "error", message })).toBe(true);
    expect(usageRefusal({ type: "turn.failed", error: { message: message.replace("’", "'") } })).toBe(true);
    expect(
      usageRefusal({
        type: "event_msg",
        payload: { type: "task_complete", error: { codex_error_info: "usage_limit_exceeded" } },
      }),
    ).toBe(true);
    expect(usageRefusal({ type: "item.completed", item: { type: "agent_message", text: message } })).toBe(
      false,
    );
    expect(usageRefusal({ type: "turn.failed", error: { message: "unexpected HTTP 429" } })).toBe(false);
    expect(usageRefusal({ type: "error", message: "invalid credentials" })).toBe(false);
  });
  const full = { usedPct: 100, windowMinutes: 300, resetsAt: new Date(100000).toISOString() };
  it("shares the account reading across simultaneous refusals and releases at the reset", async () => {
    let now = 100;
    const q = new CodexQuota(() => now);
    const read = vi.fn(async () => ({ session: full, weekly: null }));
    const [a, b] = await Promise.all([q.refused(read), q.refused(read)]);
    expect(read).toHaveBeenCalledTimes(1);
    expect(a).toEqual(b);
    expect(q.current()).toMatchObject({
      window: "session",
      rejected: true,
      resetsAt: full.resetsAt,
      utilization: 1,
    });
    now = 100000;
    expect(q.current()).toBeUndefined();
  });
  it("holds the weekly window when both are exhausted and accepts an early reset", async () => {
    const q = new CodexQuota(() => 100);
    const reading: QuotaReading = { session: full, weekly: { ...full, windowMinutes: 10080 } };
    expect(await q.refused(async () => reading)).toMatchObject({ window: "weekly", windowMinutes: 10080 });
    q.observe({ session: null, weekly: null });
    expect(q.current()).toBeDefined();
    q.observe({ session: null, weekly: { ...full, usedPct: 2 } });
    expect(q.current()).toBeUndefined();
  });
  it("keeps a refusal even if the reader fails, without inventing quota data", async () => {
    let now = 0;
    const q = new CodexQuota(() => now);
    expect(
      await q.refused(async () => {
        throw new Error("offline");
      }),
    ).toMatchObject({ rejected: true, resetsAt: null, utilization: null });
    now = 60001;
    expect(q.current()).toBeUndefined();
  });
});

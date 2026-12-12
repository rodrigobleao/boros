import { afterEach, describe, expect, it } from "vitest";
import { setup, stopHeart } from "../../test/heart-setup";

afterEach(stopHeart);

const T0 = Date.parse("2026-12-05T13:30:00Z");
const MINUTE = 60_000;

/** A heart on an injected clock whose runtime refuses the head's first `refusals` turns for quota. */
function headSetup(refusals: number) {
  let clock = T0;
  let left = refusals;
  const heard: string[] = [];
  const t = setup(
    {
      respond: (_opts, text) => {
        heard.push(text);
        return "answer";
      },
      quota: (opts) => (opts.level === "planner" && left-- > 0 ? { resetsAt: null } : undefined),
    },
    undefined,
    { now: () => new Date(clock) },
  );
  return {
    ...t,
    heard,
    advance: (ms: number) => {
      clock += ms;
    },
    answers: (id: string) =>
      t.heart.sessions.messages(id).filter((m) => m.role === "assistant" && m.text === "answer"),
  };
}

describe("a head chat message refused for quota (FIX-242)", () => {
  it("is sent again by the heart after the window resets, and answered once", async () => {
    const t = headSetup(1);
    const head = t.heart.head("app");
    await t.heart.chat(head.id, "please plan");
    expect(t.answers(head.id)).toHaveLength(0);
    const minutes = t.settings.get().feast.quotaRetryMinutes;
    t.advance((minutes + 1) * MINUTE);
    await t.heart.tick();
    await t.heart.idle();
    await t.heart.tick();
    await t.heart.idle();
    expect(t.heard.filter((h) => h.includes("please plan") && h.includes("quota stopped"))).toHaveLength(1);
    expect(t.answers(head.id)).toHaveLength(1);
  });
});

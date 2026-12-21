import { afterEach, describe, expect, it, vi } from "vitest";
import { setup, stopHeart } from "../../test/heart-setup";

afterEach(stopHeart);

const T0 = Date.parse("2026-12-05T13:30:00Z");
const MINUTE = 60_000;

describe("headTurn after a failover while a head chat waits for quota", () => {
  it("restores the quota of the runtime the session moved to, not the one it was sent on", async () => {
    let clock = T0;
    let refusals = 1;
    const t = setup(
      {
        respond: () => "answer",
        quota: (opts) => (opts.level === "planner" && refusals-- > 0 ? { resetsAt: null } : undefined),
      },
      undefined,
      { now: () => new Date(clock) },
    );
    const head = t.heart.head("app");
    await t.heart.chat(head.id, "please plan");
    const pause = t.heart.headPause(head.id);
    expect(pause).not.toBeNull();
    const sentOn = head.runtime;
    expect(sentOn).not.toBe("codex");

    // The resumed send is taken by a fallback: afterwards the live session runs on another runtime.
    const send = t.heart.sessions.send.bind(t.heart.sessions);
    const get = t.heart.sessions.get.bind(t.heart.sessions);
    let failedOver = false;
    vi.spyOn(t.heart.sessions, "send").mockImplementation(async (...args) => {
      const turn = await send(...args);
      failedOver = true;
      return turn;
    });
    vi.spyOn(t.heart.sessions, "get").mockImplementation((id) => {
      const info = get(id);
      return info && failedOver && id === head.id ? { ...info, runtime: "codex" } : info;
    });
    const restored = vi.spyOn(t.heart, "quotaRestored").mockImplementation(() => {});

    clock += (t.settings.get().feast.quotaRetryMinutes + 1) * MINUTE;
    for (let i = 0; i < 2; i++) {
      await t.heart.tick();
      await t.heart.idle();
    }

    expect(restored).toHaveBeenCalledWith("codex", pause?.window, expect.any(Date));
    expect(restored).not.toHaveBeenCalledWith(sentOn, expect.anything(), expect.anything());
  });
});

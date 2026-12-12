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

  /** Let the window reset and the heart send what waits. */
  async function reset(t: ReturnType<typeof headSetup>) {
    t.advance((t.settings.get().feast.quotaRetryMinutes + 1) * MINUTE);
    for (let i = 0; i < 2; i++) {
      await t.heart.tick();
      await t.heart.idle();
    }
  }
  const resent = (t: ReturnType<typeof headSetup>, message: string) =>
    t.heard.filter((h) => h.includes("quota stopped") && h.includes(message));

  it("still reaches the head when a turn of the heart's is refused while it waits", async () => {
    const t = headSetup(2);
    const head = t.heart.head("app");
    await t.heart.chat(head.id, "please plan");
    await t.heart.headTurn(head, "A card waits for a person.", "heart");
    expect(t.heart.headPause(head.id)?.message).toBe("please plan");
    await reset(t);
    expect(resent(t, "please plan")).toHaveLength(1);
    expect(resent(t, "A card waits for a person.")).toHaveLength(0);
    expect(t.heart.headPause(head.id)).toBeNull();
  });

  it("still reaches the head, once, when a turn of the heart's is answered while it waits", async () => {
    const t = headSetup(1);
    const head = t.heart.head("app");
    await t.heart.chat(head.id, "please plan");
    await t.heart.headTurn(head, "A card waits for a person.", "heart");
    await t.heart.idle();
    // The runtime took the heart's turn: the waiting message goes at once, before any clock moves.
    expect(resent(t, "please plan")).toHaveLength(1);
    expect(t.heart.headPause(head.id)).toBeNull();
    await reset(t);
    expect(resent(t, "please plan")).toHaveLength(1);
  });

  it("keeps a second refused message of the user with the first one", async () => {
    const t = headSetup(2);
    const head = t.heart.head("app");
    await t.heart.chat(head.id, "please plan");
    await t.heart.chat(head.id, "and add a login page");
    await reset(t);
    const turns = resent(t, "please plan");
    expect(turns).toHaveLength(1);
    expect(turns[0]).toContain("and add a login page");
    expect(t.heart.headPause(head.id)).toBeNull();
  });
});

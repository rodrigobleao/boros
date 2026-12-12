import { afterEach, describe, expect, it } from "vitest";
import { approve, createCards, newCard, report, setup, stopHeart, until } from "../../../test/heart-setup";
import type { FakeScript } from "../../runtimes/fake";
import { MAX_REVIEW_ERRORS } from "./reviewing";

afterEach(stopHeart);

const IMPLEMENT = "Implement this card now. Finish with the boros-report block.";

/** One card APP-1 whose reviewer the script refuses or fails; the fang's messages are kept in `heard`. */
function reviewSetup(script: Pick<FakeScript, "quota" | "fail">, clock: { at: number }) {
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
      ...script,
      writes: { "src/a.ts": "a\n" },
    },
    undefined,
    { now: () => new Date(clock.at) },
  );
  const status = () => t.backend.cards.get("app/APP-1")?.status;
  const start = async () => {
    await createCards(t.heart, []);
    await t.heart.command("app", "bite", "APP-1");
  };
  return { ...t, heard, status, start };
}

describe("a review the runtime refused or failed (FIX-253)", () => {
  it("waits out a quota refusal of the review and reviews again, never handing the refusal to the fang", async () => {
    const clock = { at: Date.now() };
    let refusals = 2;
    const t = reviewSetup(
      {
        quota: (opts) =>
          opts.level === "investigator" && refusals-- > 0
            ? { resetsAt: new Date(clock.at + 3_600_000).toISOString() }
            : undefined,
      },
      clock,
    );
    t.settings.update({ feast: { quotaRetryMinutes: 15 } });
    await t.start();
    for (let n = 0; n < 2; n++) {
      await until(() => t.heart.wakeups.get("app", "APP-1")?.consumedAt === null || t.status() === "done");
      // The review waits for the next try (15 minutes), not the hour to the reset.
      const wake = Date.parse(t.heart.wakeups.get("app", "APP-1")?.wakeAt ?? "");
      if (n === 0) expect(wake - clock.at).toBe(15 * 60_000);
      clock.at += 32 * 60_000;
      await t.heart.tick();
    }
    await t.heart.idle();
    expect(t.status()).toBe("done");
    expect(t.heard).toEqual([IMPLEMENT]);
    expect(t.heart.notifier.list().some((n) => n.title.startsWith("APP-1 paused until"))).toBe(true);
  });

  it("reviews again after a runtime error, never handing the error to the fang", async () => {
    const clock = { at: Date.now() };
    let failures = MAX_REVIEW_ERRORS;
    const t = reviewSetup(
      {
        fail: (opts) =>
          opts.level === "investigator" && failures-- > 0 ? "error: error_during_execution" : undefined,
      },
      clock,
    );
    await t.start();
    await t.heart.idle();
    expect(t.status()).toBe("done");
    expect(t.heard).toEqual([IMPLEMENT]);
  });

  it("fails the run when the review keeps failing, without handing the error to the fang as findings", async () => {
    const clock = { at: Date.now() };
    const t = reviewSetup(
      { fail: (opts) => (opts.level === "investigator" ? "error: error_during_execution" : undefined) },
      clock,
    );
    await t.start();
    await t.heart.idle();
    expect(t.status()).toBe("blocked");
    expect(t.heard).toEqual([IMPLEMENT]);
  });
});

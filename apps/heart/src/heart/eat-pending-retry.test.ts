import { afterEach, describe, expect, it } from "vitest";
import { newCard, report, setup, stopHeart } from "../../test/heart-setup";

afterEach(stopHeart);

describe("an eat with a card waiting for its automatic retry", () => {
  it("stays on until the retry is due and starts it", async () => {
    // Frozen: the retry becomes due only when the test moves the clock, however loaded the machine is.
    let now = Date.now();
    let headAction: unknown = null;
    let fangs = 0;
    const t = setup(
      {
        respond: (opts) => {
          if (opts.level === "planner")
            return headAction ? `\`\`\`boros-action\n${JSON.stringify(headAction)}\n\`\`\`` : "ok";
          fangs++;
          return report("blocked", { summary: "the build tool is missing" });
        },
      },
      undefined,
      { now: () => new Date(now) },
    );
    const head = t.heart.head("app");
    headAction = { action: "create_cards", cards: [newCard("APP-1")] };
    await t.heart.chat(head.id, "do it");
    headAction = null;

    await t.heart.command("app", "eat");
    await t.heart.idle();
    await t.heart.tick();
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("blocked");
    expect(t.heart.recovery.pending("app", "APP-1")).toBe(true);
    expect(t.heart.economy.eatState("app").state).toBe("eating");
    expect(fangs).toBe(1);

    now += 24 * 3_600_000;
    await t.heart.tick();
    await t.heart.idle();
    expect(fangs).toBe(2);
  });
});

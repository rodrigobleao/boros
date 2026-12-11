import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, newCard, report, setup, stopHeart } from "../../test/heart-setup";
import type { FakeScript } from "../runtimes/fake";
import { LADDER_GRACE_MS } from "./ladder";

afterEach(stopHeart);

/** A heart with a clock the test moves, and APP-1 with `status`. */
async function heartWith(script: FakeScript, status: Card["status"] = "ready") {
  let clock = new Date("2026-12-10T10:00:00.000Z");
  const env = setup(script, undefined, { now: () => clock });
  const project = env.heart.projects.get("app");
  await env.backend.createCard(
    project,
    Card.parse({ ...newCard("APP-1"), project: "app", createdAt: "2026-12-10T00:00:00Z", status }),
  );
  const bite = async () => {
    await env.heart.command("app", "bite", "APP-1");
    await env.heart.idle();
  };
  const later = async (ms: number) => {
    clock = new Date(clock.getTime() + ms);
    await env.heart.tick();
    await env.heart.autopilot.settled();
  };
  const status_ = () => env.backend.cards.get("app/APP-1")?.status;
  const comments = () => env.backend.comments.filter((c) => c.card === "APP-1").map((c) => c.body);
  const fangs = () => env.fake.sessions.filter((o) => o.level === "executor");
  return { ...env, project, bite, later, status: status_, comments, fangs };
}

describe("autopilot in the heart's tick (FIX-61)", () => {
  it("puts a card whose fang reported blocked past its automatic retry on the ladder: rewritten and Ready again", async () => {
    let fangTurns = 0;
    const t = await heartWith({
      respond: (opts) => {
        if (opts.level === "investigator") return approve;
        fangTurns++;
        return report("blocked", { summary: "the 50-run confirmation loop never finished" });
      },
      writes: { "src/first.ts": "first\n" },
    });
    await t.bite();
    await t.later(10_000);
    await t.bite();
    expect(t.status()).toBe("blocked");
    expect(t.heart.recovery.get("app", "APP-1")?.dueAt).toBeNull();

    // Inside the grace the card stays where the user can still act on it.
    await t.later(LADDER_GRACE_MS - 60_000);
    expect(t.status()).toBe("blocked");

    await t.later(60_000);
    expect(t.status()).toBe("ready");
    expect(t.comments().at(-1)).toContain("### boros retries this card");
    expect(t.comments().at(-1)).toContain("Autopilot (FIX-61)");
    expect(t.heart.autopilot.store.last("app", "APP-1", "fang_blocked")?.step).toBe("rewrite");

    const before = fangTurns;
    await t.bite();
    expect(fangTurns).toBeGreaterThan(before);
    expect(t.fangs().at(-1)?.instructions ?? "").toContain("the 50-run confirmation loop never finished");
    expect(t.heart.notifier.list().filter((n) => n.event === "card.needs_decision")).toEqual([]);
  });

  it("applies the remedy a rescue session chose and the judge approved", async () => {
    const t = await heartWith(
      {
        respond: (opts, text) => {
          if (text.startsWith("You are the boros rescue"))
            return '```boros-remedy\n{"remedy": "cancel", "reason": "the work is obsolete"}\n```';
          if (opts.instructions.includes("You are the boros judge"))
            return `\`\`\`boros-judgement\n${JSON.stringify({
              answers: [
                {
                  id: "remedy",
                  verdict: "decide",
                  choice: "Approve: cancel",
                  rationale: "it is on main already",
                  confidence: "high",
                  reversalCost: "low",
                  door: "two-way",
                },
              ],
            })}\n\`\`\``;
          return approve;
        },
      },
      "blocked",
    );
    t.settings.update({ roles: { rescue: [{ runtime: "fake", tier: "reasoning" }] } });
    t.db.run(
      "INSERT INTO autopilot_seen (project, card_id, seen_at) VALUES ('app', 'APP-1', '1970-01-01T00:00:00.000Z')",
    );
    await t.later(0);
    expect(t.status()).toBe("cancelled");
    expect(t.heart.autopilot.store.last("app", "APP-1", "unrecorded")?.step).toBe("cancel");
    expect(t.heart.notifier.list().filter((n) => n.event === "card.needs_decision")).toEqual([]);
  });

  it("puts a card blocked before the autopilot existed on the ladder at the first tick", async () => {
    const t = await heartWith({ respond: () => approve }, "blocked");
    // What the autopilot's migration records for every card blocked when it runs.
    t.db.run(
      "INSERT INTO autopilot_seen (project, card_id, seen_at) VALUES ('app', 'APP-1', '1970-01-01T00:00:00.000Z')",
    );
    await t.later(0);
    expect(t.status()).toBe("ready");
    expect(t.heart.autopilot.store.last("app", "APP-1", "unrecorded")?.step).toBe("rewrite");
  });
});

import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, newCard, replaceHeart, report, setup, stopHeart, until } from "../../test/heart-setup";
import { Heart } from "../heart";
import { finalRoundOf } from "../pipeline/runner/rescue-round";
import type { FakeScript } from "../runtimes/fake";
import { DbStepJournal } from "../supervision/journal";
import { IDLE_ANOMALY_MS } from "./anomaly";
import { LADDER_GRACE_MS } from "./ladder";
import { CARD_STALL_MINUTES } from "./stall";

const STALL_MS = CARD_STALL_MINUTES * 60_000;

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
  /** Move the clock without a tick (for a heart that replaced env.heart). */
  const forward = (ms: number) => {
    clock = new Date(clock.getTime() + ms);
  };
  const status_ = () => env.backend.cards.get("app/APP-1")?.status;
  const comments = () => env.backend.comments.filter((c) => c.card === "APP-1").map((c) => c.body);
  const fangs = () => env.fake.sessions.filter((o) => o.level === "executor");
  return { ...env, project, bite, later, forward, status: status_, comments, fangs };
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

  it("gives a card whose split answers one piece its final round, never a cancel (boros#1703)", async () => {
    const t = await heartWith(
      {
        respond: (opts, text) => {
          if (opts.instructions.includes("You are the boros replanner"))
            return `\`\`\`boros-replan\n${JSON.stringify({
              pieces: [{ title: "Whole", acceptance: ["all"], writeScope: ["src/a.ts"] }],
            })}\n\`\`\``;
          if (text.startsWith("You are the boros rescue"))
            return '```boros-remedy\n{"remedy": "split", "reason": "it is too wide"}\n```';
          if (opts.instructions.includes("You are the boros judge"))
            return `\`\`\`boros-judgement\n${JSON.stringify({
              answers: [
                {
                  id: "remedy",
                  verdict: "decide",
                  choice: "Approve: split",
                  rationale: "a smaller card may finish",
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
    expect(t.status()).toBe("ready");
    expect(finalRoundOf(t.db, "app", "APP-1")).toBe("due");
    expect(t.heart.autopilot.store.last("app", "APP-1", "unrecorded")?.step).toBe("split");
    expect(t.comments().join("\n")).not.toContain("could not be split");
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

describe("autopilot: cards blocked before it existed (FIX-189)", () => {
  /** The heart restarts on code with the autopilot, on a database where it never ran. */
  async function updated(t: Awaited<ReturnType<typeof heartWith>>) {
    // The card is in the card cache, blocked, as on the database of a heart that ran before the autopilot existed.
    await t.heart.cards(t.project);
    t.db.run("DELETE FROM autopilot_seen");
    t.db.run("DELETE FROM kv WHERE key = 'autopilot.first-start'");
    stopHeart();
    const heart = new Heart(t.heart.d);
    replaceHeart(heart);
    return heart;
  }

  it("puts a card blocked before the feature existed on the ladder at the first tick after the update", async () => {
    const t = await heartWith({ respond: () => approve }, "blocked");
    const heart = await updated(t);
    await heart.tick();
    await heart.autopilot.settled();
    expect(t.status()).toBe("ready");
    expect(heart.autopilot.store.last("app", "APP-1", "unrecorded")?.step).toBe("rewrite");
  });

  it("gives a card blocked after the update the grace", async () => {
    const t = await heartWith({ respond: () => approve }, "ready");
    const heart = await updated(t);
    const card = t.backend.cards.get("app/APP-1");
    if (!card) throw new Error("APP-1 is missing");
    await heart.setCardStatus(t.project, card, "blocked");
    await heart.tick();
    await heart.autopilot.settled();
    expect(t.status()).toBe("blocked");
  });
});

describe("autopilot: stalled cards climb the supervision ladder (FIX-189)", () => {
  /** APP-1 left in progress with nothing running it: no event, no session, no queue entry. */
  async function stalled(script: FakeScript = { respond: () => report("blocked", { summary: "stop" }) }) {
    const t = await heartWith(script, "in_progress");
    // The watch reads the card cache, as warm in a running heart as after this read.
    await t.heart.cards(t.project);
    const steps = () => {
      const attempt = t.heart.autopilot.stalls.attemptOf("app", "APP-1");
      return attempt ? new DbStepJournal(t.db).steps(attempt).map((s) => s.step) : [];
    };
    return { ...t, steps };
  }

  it("nudges a card in progress with no progress event for 30 minutes, then kills and resumes it", async () => {
    const t = await stalled();
    await t.later(0);
    await t.later(STALL_MS - 60_000);
    expect(t.steps()).toEqual([]);
    await t.later(60_000);
    expect(t.steps()).toEqual(["nudge"]);
    expect(t.fangs()).toHaveLength(0);

    await t.later(STALL_MS);
    expect(t.steps()).toEqual(["nudge", "kill-and-resume"]);
    await t.heart.idle();
    // Resumed by the tick itself, though the project does not eat.
    expect(t.fangs().length).toBeGreaterThan(0);
  });

  it("escalates a card that stays stalled after a kill-and-resume: blocked, and the escalation ladder picks it up", async () => {
    const t = await stalled();
    // Its resume never starts: the card stays stalled.
    t.heart.launch = () => {};
    await t.later(0);
    await t.later(STALL_MS);
    await t.later(STALL_MS);
    await t.later(STALL_MS);
    expect(t.steps()).toEqual(["nudge", "kill-and-resume", "escalate"]);
    await until(() => t.status() === "blocked");
    expect(t.heart.recovery.get("app", "APP-1")).toMatchObject({ cause: "stalled", dueAt: null });

    await t.later(LADDER_GRACE_MS);
    expect(t.status()).toBe("ready");
    expect(t.heart.autopilot.store.last("app", "APP-1", "stalled")?.step).toBe("rewrite");
  });

  it("never stalls a card waiting for the quota", async () => {
    const t = await stalled();
    t.heart.wakeups.schedule({
      project: "app",
      card: "APP-1",
      runtime: null,
      window: "session",
      wakeAt: "2026-12-11T10:00:00.000Z",
      parked: false,
      attempts: 0,
      loops: 0,
    });
    await t.later(0);
    await t.later(3 * STALL_MS);
    expect(t.steps()).toEqual([]);
  });
});

describe("autopilot: the nothing-running anomaly check (FIX-189)", () => {
  it("starts a card after two minutes of Ready cards, quota available and nothing running while eating", async () => {
    const t = await heartWith({ respond: () => report("blocked", { summary: "stop" }) });
    // The scheduler's bug: its fair share never names a project.
    t.heart.economy.next = () => null;
    t.heart.economy.setEat("app", "eating", null);
    await t.later(0);
    await t.later(IDLE_ANOMALY_MS - 1000);
    expect(t.fangs()).toHaveLength(0);
    await t.later(1000);
    await t.heart.idle();
    expect(t.fangs()).toHaveLength(1);
  });

  it("files a bug when no card can start and nothing explains why", async () => {
    const t = await heartWith({ respond: () => approve });
    t.heart.economy.next = () => null;
    t.heart.launch = () => {};
    t.heart.economy.setEat("app", "eating", null);
    await t.later(0);
    await t.later(IDLE_ANOMALY_MS);
    await until(() =>
      t.heart.notifier.list().some((n) => n.event === "heart.problem" && n.title.includes("idle anomaly")),
    );
    expect(t.fangs()).toHaveLength(0);
  });

  it("starts nothing and files nothing while the machine's load caps new agents", async () => {
    const t = await heartWith({ respond: () => approve });
    stopHeart();
    const heart = new Heart({
      ...t.heart.d,
      signals: () => ({ cpu: 0, memory: 1, rateLimitedRecently: false, mergeQueue: 0, freeDiskGb: 100 }),
    });
    replaceHeart(heart);
    heart.economy.setEat("app", "eating", null);
    await heart.tick();
    t.forward(IDLE_ANOMALY_MS);
    const outcomes: string[] = [];
    const check = heart.checkIdle.bind(heart);
    heart.checkIdle = (...args) => {
      const out = check(...args);
      outcomes.push(...out.map((o) => o.outcome));
      return out;
    };
    await heart.tick();
    await heart.idle();
    expect(outcomes).toEqual(["explained"]);
    expect(t.fangs()).toHaveLength(0);
    expect(heart.notifier.list().filter((n) => n.event === "heart.problem")).toEqual([]);
  });

  it("starts nothing while other projects' cards fill scheduler.maxAgents", async () => {
    const t = await heartWith({ respond: () => approve });
    t.settings.update({ scheduler: { maxAgents: 1 } });
    t.heart.economy.next = () => null;
    let release = () => {};
    // A card of another project holds the only agent slot.
    t.heart.running.set(
      "other/OTHER-1",
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    t.heart.economy.setEat("app", "eating", null);
    await t.later(0);
    await t.later(IDLE_ANOMALY_MS);
    expect(t.heart.running.has("app/APP-1")).toBe(false);
    expect(t.heart.notifier.list().filter((n) => n.event === "heart.problem")).toEqual([]);
    t.heart.running.delete("other/OTHER-1");
    release();
  });

  it("does nothing while the project does not eat", async () => {
    const t = await heartWith({ respond: () => approve });
    t.heart.economy.next = () => null;
    await t.later(0);
    await t.later(2 * IDLE_ANOMALY_MS);
    await t.heart.idle();
    expect(t.fangs()).toHaveLength(0);
    expect(t.status()).toBe("ready");
  });
});

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import {
  approve,
  chatSays,
  createCards,
  newCard,
  replaceHeart,
  report,
  setup,
  stopHeart,
  until,
} from "../../test/heart-setup";
import { Heart } from "../heart";
import type { MachineProbe } from "../inspector/probe";
import { inspectorTools } from "../inspector/registry";
import { resolveCell } from "../routing/resolve";
import { FakeAdapter, type FakeScript } from "../runtimes/fake";
import type { QuotaReading } from "../runtimes/types";

afterEach(stopHeart);

describe("a runtime quota exhausted while a card's question is researched", () => {
  const later = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
  const answer = `\`\`\`boros-decision\n${JSON.stringify({
    question: "Which database?",
    options: ["sqlite", "postgres"],
    choice: "postgres",
    rationale: "it scales",
    sources: [],
    confidence: "medium",
    reversalCost: "low",
    door: "two-way",
  })}\n\`\`\``;

  /** One card whose fang asks for research, which the runtime refuses `refusals` times. */
  function researchSetup(refusals: number) {
    let left = refusals;
    let asked = false;
    const head = {
      says: `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard("APP-1")] })}\n\`\`\``,
    };
    const t = setup({
      respond: (opts) => {
        if (opts.level === "planner") return head.says;
        if (opts.allowWebSearch) return answer;
        if (opts.level === "investigator") return approve;
        if (asked) return report("done", { lessons: [] });
        asked = true;
        return report("research_request", { lessons: [], question: "Which database?" });
      },
      quota: (opts) =>
        opts.allowWebSearch && opts.level !== "planner" && left-- > 0 ? { resetsAt: later(3.5) } : undefined,
      writes: { "src/a.ts": "a\n" },
    });
    const start = async () => {
      await createCards(t.heart, []);
      await t.heart.command("app", "bite");
    };
    const pauses = () => t.heart.notifier.list().filter((n) => n.title.includes("APP-1 paused"));
    const researched = () => t.heart.decisions.list("app", "APP-1").filter((d) => d.origin === "research");
    return { ...t, head, start, pauses, researched, paused: () => until(() => pauses().length > 0) };
  }

  function expectResearched(t: ReturnType<typeof researchSetup>) {
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
    expect(t.researched()).toEqual([expect.objectContaining({ choice: "postgres" })]);
  }

  it("tries again every quotaRetryMinutes and tells the user of the pause once", async () => {
    const t = researchSetup(2);
    t.settings.update({ feast: { quotaRetryMinutes: 0.001 } });
    await t.start();
    await t.heart.idle();
    expectResearched(t);
    expect(t.pauses()).toHaveLength(1);
    const fang = t.heart.sessions.list("app").find((s) => s.kind === "fang")?.id ?? "";
    expect(chatSays(t.heart, fang, "Paused: the runtime's session quota is used up.")).toBe(true);
    expect(chatSays(t.heart, fang, "Resumed: the runtime accepts work again.")).toBe(true);
  });

  it("continues on boros resume", async () => {
    const t = researchSetup(1);
    await t.start();
    await t.paused();
    expect(await t.heart.resumeQuota("app")).toContain("Resumed APP-1");
    await t.heart.idle();
    expectResearched(t);
  });

  it("continues when a reading shows the window reset early", async () => {
    const t = researchSetup(1);
    await t.start();
    await t.paused();
    t.heart.usage.onRateLimit("fake", {
      type: "rate_limit",
      window: "session",
      windowMinutes: 300,
      utilization: null,
      resetsAt: later(5),
      rejected: false,
      source: "test",
    });
    await t.heart.idle();
    expectResearched(t);
  });

  it("stops waiting when its card is cancelled, and records no decision", async () => {
    const t = researchSetup(1);
    await t.start();
    await t.paused();
    t.head.says = `\`\`\`boros-action\n${JSON.stringify({ action: "cancel_card", card: "APP-1", reason: "not now" })}\n\`\`\``;
    await t.heart.chat(t.heart.head("app").id, "cancel it");
    await t.heart.idle();
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("cancelled");
    expect(t.researched()).toEqual([]);
  });
});

describe("a runtime quota exhausted while a card runs", () => {
  /** With `clock`, the heart runs on that injected clock and a test moves it with `advance`. */
  function quotaSetup(refusals: number, resetsAt: () => string | null, clock?: { at: number }) {
    let left = refusals;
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
        quota: (opts) => (opts.level === "executor" && left-- > 0 ? { resetsAt: resetsAt() } : undefined),
        writes: { "src/a.ts": "a\n" },
      },
      undefined,
      clock ? { now: () => new Date(clock.at) } : {},
    );
    /**
     * Wait for the card's stored quota wake-up to be pending, then move the clock past any backoff and tick: the
     * resumed card resends its message (HEART-23).
     */
    const resume = async () => {
      // A wake-up due at once may be taken by the card's own check first: the card may be done already.
      await until(
        () =>
          t.heart.wakeups.get("app", "APP-1")?.consumedAt === null ||
          t.backend.cards.get("app/APP-1")?.status === "done",
      );
      if (clock) clock.at += 4 * 60_000;
      await t.heart.tick();
    };
    return { ...t, heard, resume };
  }

  it("pauses the card until the quota resets and resends the same message, never blocking it", async () => {
    // More refusals than quality.cardFailureLimit (2): a quota is not a failure of the agent.
    const clock = { at: Date.now() };
    const t = quotaSetup(3, () => new Date(clock.at - 1_000).toISOString(), clock);
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    // The first resend is due at once; each resend refused at once backs off (HEART-23).
    for (let n = 0; n < 3; n++) await t.resume();
    await t.heart.idle();
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
    expect(t.heard).toEqual(["Implement this card now. Finish with the boros-report block."]);
    expect(t.heart.sessions.list("app").filter((s) => s.kind === "fang")).toHaveLength(1);
    expect(t.heart.notifier.list().some((n) => n.title.includes("APP-1 paused"))).toBe(true);
  });

  it("can be cancelled while it waits for the quota", async () => {
    const t = quotaSetup(1, () => new Date(Date.now() + 3_600_000).toISOString());
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await until(() => t.heart.notifier.list().some((n) => n.title.includes("APP-1 paused")));
    expect(t.heart.runner.cancel("app", "APP-1", "not now")).toBe(true);
    await t.heart.idle();
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("cancelled");
    expect(t.heard).toEqual([]);
  });

  const paused = (t: ReturnType<typeof quotaSetup>) =>
    until(() => t.heart.notifier.list().some((n) => n.title.includes("APP-1 paused")));
  const later = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();

  it("tries again every quotaRetryMinutes, long before the stored reset, and notifies the pause once", async () => {
    const clock = { at: Date.now() };
    const t = quotaSetup(2, () => new Date(clock.at + 3.5 * 3_600_000).toISOString(), clock);
    t.settings.update({ feast: { quotaRetryMinutes: 0.001 } });
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    // The retry comes long before the stored reset; the resend refused at once backs off (HEART-23).
    for (let n = 0; n < 2; n++) await t.resume();
    await t.heart.idle();
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
    expect(t.heard).toEqual(["Implement this card now. Finish with the boros-report block."]);
    expect(t.heart.notifier.list().filter((n) => n.title.includes("APP-1 paused"))).toHaveLength(1);
    const fang = t.heart.sessions.list("app").find((s) => s.kind === "fang");
    expect(fang && chatSays(t.heart, fang.id, "Resumed: the runtime accepts work again.")).toBe(true);
  });

  it("resumes a paused eat once a paused card's retry is accepted", async () => {
    const t = quotaSetup(1, () => later(3.5));
    t.settings.update({ feast: { quotaRetryMinutes: 0.001 } });
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await paused(t);
    t.heart.economy.setEat("app", "paused", "usage");
    await t.heart.idle();
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
    expect(
      t.heart.notifier.list().some((n) => n.event === "eat.resumed" && n.body.includes("accepts work again")),
    ).toBe(true);
  });

  it("resumes a paused card and a paused eat when a reading shows the window reset early", async () => {
    const t = quotaSetup(1, () => later(3.5));
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await paused(t);
    t.heart.economy.setEat("app", "paused", "usage");
    // The first reading after the early reset: a later reset time and no percentage.
    t.heart.usage.onRateLimit("fake", {
      type: "rate_limit",
      window: "session",
      windowMinutes: 300,
      utilization: null,
      resetsAt: later(5),
      rejected: false,
      source: "test",
    });
    await t.heart.idle();
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
    expect(t.heart.notifier.list().filter((n) => n.event === "usage.reset")).toHaveLength(1);
    expect(t.heart.notifier.list().some((n) => n.event === "eat.resumed")).toBe(true);
    expect(t.heart.sessions.list("app").filter((s) => s.kind === "fang")).toHaveLength(1);
  });

  it("ends every quota pause of the project on boros resume, keeping the card's session and branch", async () => {
    const t = quotaSetup(1, () => later(3.5));
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await paused(t);
    t.heart.economy.setEat("app", "paused", "usage");
    const reply = await t.heart.resumeQuota("app");
    expect(reply).toContain("Resumed APP-1");
    expect(reply).toContain("The eat of app resumed");
    await t.heart.idle();
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
    expect(t.heart.sessions.list("app").filter((s) => s.kind === "fang")).toHaveLength(1);
    expect(t.backend.prs.map((p) => p.branch)).toEqual(["feat/APP-1-card-app-1"]);
    expect(t.heart.notifier.list().some((n) => n.title.includes("APP-1 cancelled"))).toBe(false);
  });

  it("says when nothing of the project is paused for quota", async () => {
    const t = quotaSetup(0, () => null);
    expect(await t.heart.resumeQuota("app")).toBe("Nothing of app is paused for quota.");
  });
});

describe("lick all across a quota pause (principle 5)", () => {
  const judged = `Judged.\n\`\`\`boros-judgement\n${JSON.stringify({
    answers: [
      {
        id: "db",
        verdict: "decide",
        choice: "SQLite",
        rationale: "built in",
        confidence: "high",
        reversalCost: "low",
        door: "two-way",
      },
    ],
  })}\n\`\`\``;
  const isJudge = (o: { instructions: string }) => o.instructions.includes("You are the boros judge");
  const HOUR = 3_600_000;

  /**
   * Heads ask one question on `lick`, the judge answers it, and the head then promotes the card. While `limit.on`
   * names who is refused, that agent's turns end with the runtime's limit: the head's turn after the judge's answer,
   * or the judge's.
   */
  function limitedSetup(cards: number) {
    let clock = Date.now();
    const limit: { on: "head" | "judge" | null } = { on: "head" };
    const env = setup(
      {
        quota: (opts, text) => {
          const hit =
            limit.on === "head"
              ? opts.level === "planner" && text.includes("Which database for")
              : limit.on === "judge" && isJudge(opts);
          return hit ? { resetsAt: new Date(clock + HOUR).toISOString() } : undefined;
        },
        respond: (opts, text) => {
          if (isJudge(opts)) return judged;
          if (opts.level !== "planner") return "ok";
          const answered = /Which database for (APP-\d+)\?: SQLite/.exec(text);
          if (answered)
            return `Summary.\n\`\`\`boros-action\n${JSON.stringify({
              action: "promote_card",
              card: answered[1],
              fields: { risk: "low", writeScope: ["src/**"], acceptance: ["it works"], tokenBudget: 300000 },
            })}\n\`\`\``;
          // The first lick, or the heart asking for the questions again after a refused judge.
          const id =
            /lick (APP-\d+)/.exec(text)?.[1] ?? (text.includes("ask them again") ? "APP-1" : undefined);
          if (!id) return "ok";
          return `Questions.\n\`\`\`boros-questions\n${JSON.stringify({
            groups: [
              {
                title: "db",
                questions: [
                  {
                    id: "db",
                    text: `Which database for ${id}?`,
                    options: [{ label: "SQLite" }, { label: "Postgres" }],
                    recommended: 0,
                    reason: "simplest",
                  },
                ],
              },
            ],
          })}\n\`\`\``;
        },
      },
      undefined,
      { now: () => new Date(clock) },
    );
    for (let n = 1; n <= cards; n++)
      env.backend.cards.set(
        `app/APP-${n}`,
        Card.parse({
          ...newCard(`APP-${n}`),
          project: "app",
          status: "backlog",
          backlog: "near-term",
          writeScope: [],
          acceptance: [],
          createdAt: `2026-01-${String(n).padStart(2, "0")}T00:00:00Z`,
        }),
      );
    const states = () => env.heart.interviews.view("app")?.entries.map((e) => `${e.card}:${e.state}`) ?? [];
    const paused = () =>
      env.heart.interviews
        .pausedByQuota()
        .map((p) => p.card)
        .sort();
    const status = (n: number) => env.backend.cards.get(`app/APP-${n}`)?.status;
    const allReady = () => Array.from({ length: cards }, (_, i) => status(i + 1)).every((s) => s === "ready");
    const chatOf = (card: string) => env.heart.sessions.chats.latestForCard("app", card)?.sessionId ?? "";
    const pauses = (card: string) =>
      env.heart.sessions.messages(chatOf(card)).filter((m) => m.text.startsWith("Paused:")).length;
    const advance = (ms: number) => {
      clock += ms;
    };
    return { ...env, limit, states, paused, status, allReady, chatOf, pauses, advance, now: () => clock };
  }

  const five = ["APP-1", "APP-2", "APP-3", "APP-4", "APP-5"];

  it("marks an interview whose head hit the limit as paused by quota, not answered", async () => {
    const t = limitedSetup(7);
    await t.heart.command("app", "lick", "all");
    await until(() => t.paused().length === 5);

    expect(t.paused()).toEqual(five);
    expect(t.states()).toEqual([...five.map((c) => `${c}:open`), "APP-6:queued", "APP-7:queued"]);
    expect(t.pauses("APP-1")).toBe(1);
    await t.heart.tick();
    await t.heart.idle();
    expect(t.paused()).toEqual(five);
  });

  it("continues every paused interview when the window resets and finishes the queue", async () => {
    const t = limitedSetup(7);
    await t.heart.command("app", "lick", "all");
    await until(() => t.paused().length === 5);

    t.limit.on = null;
    t.advance(HOUR + 1);
    await t.heart.tick();
    await until(() => t.allReady() && t.heart.interviews.view("app") === null);

    expect(t.allReady()).toBe(true);
    expect(t.heart.interviews.view("app")).toBeNull();
    expect(t.paused()).toEqual([]);
  });

  it("tries again before the reset and stays paused while refused, saying so once", async () => {
    const t = limitedSetup(1);
    await t.heart.command("app", "lick", "all");
    await until(() => t.paused().length === 1);
    const asked = () =>
      t.heart.sessions.messages(t.chatOf("APP-1")).filter((m) => m.text.includes("quota stopped your last"))
        .length;

    t.advance(16 * 60_000);
    await t.heart.tick();
    await until(() => asked() === 1);
    await t.heart.idle();
    expect(t.paused()).toEqual(["APP-1"]);
    expect(t.pauses("APP-1")).toBe(1);

    t.limit.on = null;
    t.advance(16 * 60_000);
    await t.heart.tick();
    await until(() => t.status(1) === "ready");
    expect(t.status(1)).toBe("ready");
  });

  it("pauses, instead of waiting for the user, when the judge hits the limit", async () => {
    const t = limitedSetup(1);
    t.limit.on = "judge";
    await t.heart.command("app", "lick", "all");
    await until(() => t.paused().length === 1);

    expect(t.states()).toEqual(["APP-1:open"]);
    expect(t.heart.decisions.list("app", "interview")).toEqual([]);
    expect(t.heart.notifier.list().map((n) => n.event)).not.toContain("head.question");

    t.limit.on = null;
    t.advance(HOUR + 1);
    await t.heart.tick();
    await until(() => t.status(1) === "ready");
    expect(t.status(1)).toBe("ready");
  });

  it("keeps an interview paused across a restart and continues it once, after the reset", async () => {
    const t = limitedSetup(1);
    await t.heart.command("app", "lick", "all");
    await until(() => t.paused().length === 1);
    await t.heart.idle();
    t.heart.stop();

    const restarted = new Heart({
      paths: t.paths,
      db: t.db,
      settings: t.settings,
      backend: t.backend,
      adapters: { fake: t.fake },
      signals: () => ({ cpu: 0.1, memory: 0.1, rateLimitedRecently: false, mergeQueue: 0, freeDiskGb: 100 }),
      update: { restart: () => {}, checkEveryMs: Number.POSITIVE_INFINITY },
      agentTempDirs: [],
      quotaMarginMs: 0,
      now: () => new Date(t.now()),
    });
    replaceHeart(restarted);
    await restarted.recover();
    await restarted.resumeInterviews();
    await restarted.idle();
    const chat = t.chatOf("APP-1");
    expect(chatSays(restarted, chat, "boros restarted during this interview")).toBe(false);

    t.limit.on = null;
    t.advance(HOUR + 1);
    await restarted.tick();
    await until(() => t.status(1) === "ready");
    expect(t.status(1)).toBe("ready");
  });

  it("continues paused interviews at once on boros resume", async () => {
    const t = limitedSetup(1);
    await t.heart.command("app", "lick", "all");
    await until(() => t.paused().length === 1);

    t.limit.on = null;
    expect(await t.heart.resumeQuota("app")).toContain("APP-1");
    await until(() => t.status(1) === "ready");
    expect(t.status(1)).toBe("ready");
  });

  it("opens queued interviews once the window that held them has reset, with nothing running", async () => {
    const t = limitedSetup(1);
    t.limit.on = null;
    t.heart.usage.onRateLimit("fake", {
      type: "rate_limit",
      window: "session",
      windowMinutes: 300,
      utilization: 0.95,
      resetsAt: new Date(t.now() + HOUR).toISOString(),
      rejected: false,
      source: "test",
    });
    await t.heart.command("app", "lick", "all");
    expect(t.states()).toEqual(["APP-1:queued"]);

    t.advance(HOUR + 1);
    await t.heart.tick();
    await until(() => t.status(1) === "ready");
    expect(t.status(1)).toBe("ready");
  });
});

describe("quota without probes (HEART-14)", () => {
  const T0 = Date.parse("2026-12-09T10:00:00Z");
  const iso = (ms: number) => new Date(ms).toISOString();

  function readerSetup(reading: FakeScript["quotaReading"]) {
    let clock = T0;
    const t = setup({ quotaReading: reading }, undefined, { now: () => new Date(clock) });
    // A used-up session window, read at T0, and an eat paused for it.
    t.heart.usage.onRateLimit("fake", {
      type: "rate_limit",
      window: "session",
      windowMinutes: 300,
      utilization: 1,
      resetsAt: iso(T0 + 3 * 3_600_000),
      rejected: false,
      source: "test",
    });
    t.heart.economy.setEat("app", "paused", "usage");
    return {
      ...t,
      advance: (ms: number) => {
        clock += ms;
      },
    };
  }

  const laterWindow = (): QuotaReading => ({
    session: { usedPct: 5, windowMinutes: 300, resetsAt: iso(T0 + 8 * 3_600_000) },
    weekly: null,
  });

  it("updates the usage and fires usage.reset from the reader when the stored reading is older than 5 minutes", async () => {
    const t = readerSetup(laterWindow);
    t.advance(6 * 60_000);
    await t.heart.tick();
    await until(() => t.heart.usage.get("fake").session.usedPct === 5);
    expect(t.fake.quotaReads).toBe(1);
    expect(t.heart.notifier.list().filter((n) => n.event === "usage.reset")).toHaveLength(1);
    expect(t.fake.sessions).toHaveLength(0);
  });

  it("does not read again while the stored reading is younger than 5 minutes", async () => {
    const t = readerSetup(laterWindow);
    t.advance(2 * 60_000);
    await t.heart.tick();
    expect(t.fake.quotaReads).toBe(0);
  });

  it("checks for early resets while a bitten card waits without an eat", async () => {
    const t = readerSetup(laterWindow);
    t.heart.economy.setEat("app", "idle", null);
    t.heart.wakeups.schedule({
      project: "app",
      card: "APP-9",
      runtime: "fake",
      window: "session",
      wakeAt: iso(T0 + 3600000),
      parked: true,
      attempts: 0,
      loops: 0,
    });
    t.advance(6 * 60000);
    await t.heart.readQuotas(false);
    await until(() => t.heart.usage.get("fake").session.usedPct === 5);
    expect(t.fake.quotaReads).toBe(1);
    expect(t.heart.usage.get("fake").session.usedPct).toBe(5);
    expect(t.fake.sessions).toHaveLength(0);
  });

  it("does not read when no eat or card is paused for quota", async () => {
    const t = readerSetup(laterWindow);
    t.heart.economy.setEat("app", "idle", null);
    t.advance(10 * 60_000);
    await t.heart.tick();
    expect(t.fake.quotaReads).toBe(0);
  });

  it("keeps the reading, logs the runtime and the cause, and goes on when the reader fails", async () => {
    const t = readerSetup(() => {
      throw new Error("codex: command not found");
    });
    t.advance(6 * 60_000);
    await t.heart.tick();
    await until(() => t.logged.some((l) => l.includes("codex: command not found")));
    expect(t.heart.usage.get("fake").session.usedPct).toBe(100);
    expect(t.logged.some((l) => l.includes("fake") && l.includes("codex: command not found"))).toBe(true);
    expect(t.heart.notifier.list().filter((n) => n.event === "usage.reset")).toHaveLength(0);
  });

  it("tries a failing reader once per 5 minutes, not on every tick", async () => {
    const t = readerSetup(() => {
      throw new Error("codex: command not found");
    });
    t.advance(6 * 60_000);
    await t.heart.tick();
    await until(() => t.fake.quotaReads === 1);
    await until(() => t.logged.some((l) => l.includes("codex: command not found")));
    // The tick's read round runs in the background: let it end before the next tick can start one.
    await new Promise((r) => setTimeout(r, 20));
    t.advance(10_000);
    await t.heart.tick();
    expect(t.fake.quotaReads).toBe(1);
    t.advance(5 * 60_000);
    await t.heart.tick();
    await until(() => t.fake.quotaReads === 2);
    expect(t.fake.quotaReads).toBe(2);
  });

  it("reads once when the heart boots, without starting a turn", async () => {
    const t = readerSetup(laterWindow);
    t.heart.start(1_000_000);
    for (let i = 0; i < 200 && t.fake.quotaReads === 0; i++) await new Promise((r) => setTimeout(r, 10));
    t.heart.stop();
    expect(t.fake.quotaReads).toBeGreaterThanOrEqual(1);
    expect(t.heart.usage.get("fake").session.usedPct).toBe(5);
    expect(t.fake.sessions).toHaveLength(0);
  });
});

describe("quota readings that expire or belong to an old plan (FIX-90)", () => {
  const sessionReading = (utilization: number, resetsAt: string) => ({
    type: "rate_limit" as const,
    window: "session" as const,
    windowMinutes: 300,
    utilization,
    resetsAt,
    rejected: false,
    source: "test",
  });

  it("clears the runtime's readings and notes it in the digest when the plan changes in Settings", async () => {
    const t = setup({});
    t.heart.usage.onRateLimit("fake", sessionReading(0.6, new Date(Date.now() + 3_600_000).toISOString()));
    await t.heart.tick();
    expect(t.heart.usage.get("fake").session.usedPct).toBe(60);

    t.settings.update({ runtimes: { fake: { plan: "team" } } });
    await t.heart.tick();
    expect(t.heart.usage.get("fake").session.usedPct).toBeNull();
    const note = (await t.heart.digest.view("app")).items.find((i) => i.kind === "note");
    expect(note?.title).toBe("fake: plan or limits changed");
    expect(note?.detail).toContain("the plan changed in Settings from unset to team");
  });

  it("shows a window whose reading expired as unknown since its reset, in the head's status file and the digest", async () => {
    let now = Date.parse("2026-12-05T13:30:00Z");
    const t = setup({}, undefined, { now: () => new Date(now) });
    t.heart.usage.onRateLimit("fake", sessionReading(0.6, "2026-12-05T14:00:00.000Z"));
    now += 31 * 60_000;
    await t.heart.status.write(t.heart.projects.get("app"));
    const cards = readFileSync(join(t.heart.status.dir("app"), "cards.md"), "utf8");
    expect(cards).toContain("Quota: fake session unknown since 2026-12-05T14:00:00.000Z, weekly unknown");
    expect((await t.heart.digest.view("app")).quota[0]).toBe(
      "fake session unknown since 2026-12-05T14:00:00.000Z, weekly unknown",
    );
  });
});

describe("a judge refused for quota in a head chat outside lick all", () => {
  const fenced = (block: string, body: unknown) => `\`\`\`${block}\n${JSON.stringify(body)}\n\`\`\``;
  const asked = fenced("boros-questions", {
    groups: [
      {
        title: "Storage",
        questions: [
          {
            id: "db",
            text: "Which database?",
            options: [{ label: "SQLite" }, { label: "Postgres" }],
            recommended: 0,
            reason: "simplest",
          },
        ],
      },
    ],
  });
  const verdict = fenced("boros-judgement", {
    answers: [
      {
        id: "db",
        verdict: "decide",
        choice: "Postgres",
        rationale: "simplest",
        confidence: "high",
        reversalCost: "low",
        door: "two-way",
      },
    ],
  });

  /** An autonomous chat outside lick all whose judge is refused for quota `times` times. */
  function refusedSetup(times: number) {
    let left = times;
    const isJudge = (opts: { instructions: string }) => opts.instructions.includes("You are the boros judge");
    const headHeard: string[] = [];
    const t = setup({
      quota: (opts) => (isJudge(opts) && left-- > 0 ? { resetsAt: null } : undefined),
      respond: (opts, text) => {
        if (isJudge(opts)) return verdict;
        headHeard.push(text);
        return headHeard.length === 1 ? asked : "Thanks, planning now.";
      },
    });
    const head = t.heart.head("app");
    t.heart.setChatMode(head.id, "autonomous");
    const refused = () => t.heart.judgeWaits.size > 0;
    const judges = () => t.fake.sessions.filter(isJudge).length;
    return { ...t, head, headHeard, refused, judges };
  }

  it("waits and asks the judge again, researching nothing", async () => {
    const t = refusedSetup(2);
    t.settings.update({ feast: { quotaRetryMinutes: 0.001 } });
    await t.heart.chat(t.head.id, "plan");
    expect(t.judges()).toBe(3);
    expect(t.headHeard.at(-1)).toMatch(/Which database\?: Postgres$/);
    expect(t.heart.decisions.list("app", "interview").map((d) => d.origin)).toEqual(["judge"]);
  });

  it("narrates the judge's quota wait and posts no notice of it in the Boros Head chat", async () => {
    const t = refusedSetup(1);
    /** What boros itself says in the Boros Head chat. */
    const notices = () =>
      t.heart.sessions
        .messages(t.head.id)
        .filter((m) => m.role === "system")
        .map((m) => m.text);
    // The user's own switch to autonomous mode, and the judge taking the head's question.
    const asked = [
      expect.stringMatching(/^Autonomous mode: the judge answers this chat's next questions for you/),
      "The judge answers 1 question(s) for you.",
    ];
    const narrated = async () => {
      await t.heart.eventConsumers.idle();
      return t.heart.narrator
        .list(null)
        .filter((n) => n.kind.startsWith("quota."))
        .map((n) => `${n.what} ${n.did}`);
    };
    // The provider names no reset time: boros asks the judge again at its next try.
    t.settings.update({ feast: { quotaRetryMinutes: 0.01 } });
    const turn = t.heart.chat(t.head.id, "plan");
    await until(t.refused);
    // While the judge waits: the wait is the narration of the refusal (boros#314), the chat holds no notice.
    const refusal = "The fake session quota refused work. boros pauses that work and tries again later.";
    expect(await narrated()).toEqual([refusal]);
    expect(notices()).toEqual(asked);

    await turn;
    expect(t.judges()).toBe(2);
    // The next try was accepted: the resumption is narrated too (newest first).
    expect(await narrated()).toEqual([
      "The fake session quota reset. boros resumes the work that waited for it.",
      refusal,
    ]);
    // The judge's answer follows: still no notice of the wait or of its end.
    expect(notices()).toEqual([
      ...asked,
      expect.stringMatching(/^The judge answered for you, provisionally/),
      "Which database?: Postgres",
    ]);
  });

  it("records no reset for the runtime that refused the judge when another runtime gives the verdict", async () => {
    const isJudge = (opts: { instructions: string }) => opts.instructions.includes("You are the boros judge");
    let heard = 0;
    // The fake runtime refuses every judge; Codex, which the routing names only later, answers.
    const t = setup({
      quota: (opts) => (isJudge(opts) ? { resetsAt: null } : undefined),
      respond: () => (heard++ === 0 ? asked : "Thanks, planning now."),
    });
    const codex = new FakeAdapter({ respond: () => verdict });
    stopHeart();
    const heart = new Heart({ ...t.heart.d, adapters: { fake: t.fake, codex }, isolated: () => true });
    replaceHeart(heart);
    // Codex's AI: a copy of a catalogue entry under its own id, runtime and family.
    const astra = t.settings
      .get()
      .ais.slice(0, 1)
      .map((a) => ({
        ...a,
        id: "codex-astra-high",
        runtime: "codex" as const,
        model: "astra",
        family: "openai",
      }));
    t.settings.update({
      feast: { quotaRetryMinutes: 0.01 },
      runtimes: { codex: { enabled: true } },
      ais: [...t.settings.get().ais, ...astra],
    });
    const head = heart.head("app");
    heart.setChatMode(head.id, "autonomous");
    const logged = () =>
      t.db
        .all<{ kind: string; data: string }>(
          "SELECT kind, data FROM events WHERE kind LIKE 'quota.%' ORDER BY seq",
        )
        .map((e) => `${e.kind} ${(JSON.parse(e.data) as { runtime: string }).runtime}`);
    const turn = heart.chat(head.id, "plan");
    await until(() => heart.judgeWaits.size > 0);
    expect(logged()).toEqual(["quota.refused fake"]);

    // While the judge waits, the routing gives its role to Codex: the next try is answered there.
    const judge = {
      default: ["codex-astra-high"],
      low: null,
      medium: null,
      high: null,
      alternateFamily: false,
    };
    t.settings.update({ routing: { matrix: { ...t.settings.get().routing.matrix, judge } } });
    await turn;
    expect(codex.sessions).toHaveLength(1);
    expect(heart.decisions.list("app", "interview").map((d) => d.origin)).toEqual(["judge"]);
    // The fake runtime never took a turn again: its refusal stays open in the log.
    expect(logged()).toEqual(["quota.refused fake"]);
  });

  it("still tells a free chat once that the judge waits for quota", async () => {
    const t = refusedSetup(2);
    t.settings.update({ feast: { quotaRetryMinutes: 0.001 } });
    const free = t.heart.createChat("app");
    t.heart.setChatMode(free.id, "autonomous");
    await t.heart.chat(free.id, "plan");
    expect(t.judges()).toBe(3);
    const pauses = t.heart.sessions.messages(free.id).filter((m) => m.text.startsWith("Paused:"));
    expect(pauses).toHaveLength(1);
    expect(pauses[0]?.text).toContain("The judge answers these questions by itself at");
    expect(t.heart.sessions.messages(t.head.id).filter((m) => m.text.startsWith("Paused:"))).toEqual([]);
  });

  it("asks a waiting judge again at once on boros resume", async () => {
    const t = refusedSetup(1);
    const turn = t.heart.chat(t.head.id, "plan");
    await until(t.refused);
    await t.heart.resumeQuota("app");
    await turn;
    expect(t.judges()).toBe(2);
    expect(t.headHeard.at(-1)).toMatch(/Which database\?: Postgres$/);
  });

  it("leaves the questions to the user when the chat turns manual while the judge waits", async () => {
    const t = refusedSetup(1);
    const turn = t.heart.chat(t.head.id, "plan");
    await until(t.refused);
    t.heart.setChatMode(t.head.id, "manual");
    await t.heart.resumeQuota("app");
    await turn;
    expect(t.judges()).toBe(1);
    expect(t.headHeard).toHaveLength(1);
  });

  it("drops the questions when the chat moves on while the judge waits", async () => {
    const t = refusedSetup(1);
    const turn = t.heart.chat(t.head.id, "plan");
    await until(t.refused);
    await t.heart.chat(t.head.id, "never mind");
    await t.heart.resumeQuota("app");
    await turn;
    expect(t.judges()).toBe(1);
    expect(t.headHeard).toHaveLength(2);
  });
});

describe("self-consumption dispatch (boros#1203)", () => {
  const later = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();

  /**
   * A heart with self-consumption on (low risk only) and the given cards, each with its own write scope. Fangs end
   * their card done; `started` lists the cards whose fang ran, in order; `refuse` makes a card's first turn refused
   * for quota with a reset hours away.
   */
  async function dispatchSetup(cards: Array<Partial<Card> & { id: string }>, refuse: string[] = []) {
    const started: string[] = [];
    const refused = new Set<string>();
    const idOf = (cwd: string | undefined) =>
      [...cards.map((c) => c.id), ...extra].find((c) => cwd?.endsWith(c));
    const extra: string[] = [];
    const t = setup({
      respond: (opts) => {
        if (opts.level === "investigator") return approve;
        if (opts.level !== "executor") return "ok";
        const id = idOf(opts.cwd);
        if (id && !started.includes(id)) started.push(id);
        return report("done", { lessons: [] });
      },
      quota: (opts) => {
        const id = idOf(opts.cwd);
        if (opts.level !== "executor" || !id || !refuse.includes(id) || refused.has(id)) return undefined;
        refused.add(id);
        return { resetsAt: later(3.5) };
      },
      writes: (opts) => {
        const id = idOf(opts.cwd);
        return id ? { [`src/${id}/a.ts`]: `${id}\n` } : {};
      },
    });
    t.settings.update({
      selfConsumption: { mode: "on", eligibleRisks: ["low"] },
      feast: { quotaRetryMinutes: 60 },
    });
    const project = t.heart.projects.get("app");
    const add = async (c: Partial<Card> & { id: string }, i = 0) => {
      if (!cards.some((x) => x.id === c.id)) extra.push(c.id);
      await t.backend.createCard(
        project,
        Card.parse({
          ...newCard(c.id),
          writeScope: [`src/${c.id}/**`],
          project: "app",
          status: "ready",
          createdAt: `2026-12-0${i + 1}T00:00:00Z`,
          ...c,
        }),
      );
    };
    for (const [i, c] of cards.entries()) await add(c, i);
    const status = (id: string) => t.backend.cards.get(`app/${id}`)?.status;
    const run = async () => {
      await t.heart.tick();
      await t.heart.idle();
    };
    return { ...t, project, started, add, status, run };
  }

  /** A provider reading of the fake runtime's session and weekly windows at `pct` (0..1). */
  const read = (t: ReturnType<typeof setup>, pct: number, resets: string) => {
    for (const window of ["session", "weekly"] as const)
      t.heart.usage.onRateLimit("fake", {
        type: "rate_limit",
        window,
        windowMinutes: window === "session" ? 300 : 10_080,
        utilization: pct,
        resetsAt: resets,
        rejected: false,
        source: "test",
      });
  };

  it("starts a Ready card on the tick without an eat, while usage is unknown", async () => {
    const t = await dispatchSetup([{ id: "APP-1" }]);
    expect(t.heart.usage.get("fake").session.usedPct).toBeNull();
    await t.run();
    expect(t.started).toEqual(["APP-1"]);
    expect(t.status("APP-1")).toBe("done");
    expect(t.heart.economy.eatState("app").state).toBe("idle");
  });

  it("starts a Ready card on the tick without an eat, while both windows read nearly full", async () => {
    const t = await dispatchSetup([{ id: "APP-1" }]);
    read(t, 0.99, later(2));
    expect(t.heart.usage.get("fake").weekly.usedPct).toBe(99);
    await t.run();
    expect(t.started).toEqual(["APP-1"]);
  });

  it("starts only dispatchable cards, in the scheduler's order", async () => {
    const t = await dispatchSetup([
      { id: "APP-1", createdAt: "2026-12-02T00:00:00Z" },
      { id: "APP-2", risk: "high" },
      { id: "APP-3", status: "backlog" },
      { id: "APP-4", dependsOn: ["APP-7"] },
      { id: "APP-7", status: "blocked" },
      { id: "APP-5" },
      { id: "APP-6", createdAt: "2026-12-01T00:00:00Z" },
    ]);
    // APP-5 waits for a quota wake-up of its own, on a runtime no other card uses.
    t.heart.wakeups.schedule({
      project: "app",
      card: "APP-5",
      runtime: "claude",
      window: "session",
      wakeAt: later(1),
      parked: true,
      attempts: 0,
      loops: 0,
    });
    t.settings.update({ scheduler: { maxAgents: 1 } });
    await t.run();
    await t.run();
    await t.run();
    // The oldest dispatchable card first; high risk, backlog, a dependency not merged and a pending wake-up never start.
    expect(t.started).toEqual(["APP-6", "APP-1"]);
    expect(t.status("APP-2")).toBe("ready");
    expect(t.status("APP-3")).toBe("backlog");
    expect(t.status("APP-4")).toBe("ready");
    expect(t.status("APP-5")).toBe("ready");
  });

  it("starts nothing during an update drain", async () => {
    const t = await dispatchSetup([{ id: "APP-1" }]);
    const since = Date.now();
    Object.assign(t.heart.updater, {
      holding: () => true,
      drain: () => ({ since, deadline: since + 3_600_000 }),
    });
    await t.run();
    expect(t.started).toEqual([]);
    expect(t.status("APP-1")).toBe("ready");
  });

  it("pauses its runtime after a quota refusal until a reading shows the window reset", async () => {
    const t = await dispatchSetup([{ id: "APP-1" }], ["APP-1"]);
    await t.heart.tick();
    await until(() => t.heart.notifier.list().some((n) => n.title.includes("APP-1 paused")));
    expect(t.heart.wakeups.get("app", "APP-1")).toMatchObject({ runtime: "fake", consumedAt: null });
    // A card that became Ready after the refusal waits: its runtime refused a turn.
    await t.add({ id: "APP-2" });
    await t.heart.tick();
    expect(t.heart.running.has("app/APP-1")).toBe(true);
    expect(t.started).toEqual([]);
    expect(t.status("APP-2")).toBe("ready");
    const card = t.backend.cards.get("app/APP-2") as Card;
    expect(t.heart.cardHold("app", card)).toContain("self-consumption starts no card of fake");
    // The provider shows the window reset: the paused card resumes and the waiting one starts.
    t.heart.quotaReset("fake", "session");
    await t.heart.tick();
    await t.heart.idle();
    await t.run();
    expect(t.status("APP-1")).toBe("done");
    expect(t.status("APP-2")).toBe("done");
    expect(t.started).toEqual(["APP-1", "APP-2"]);
  });

  it("keeps starting cards routed to another runtime while one runtime waits for its quota", async () => {
    const t = await dispatchSetup([{ id: "APP-1" }]);
    t.heart.wakeups.schedule({
      project: "app",
      card: "APP-9",
      runtime: "claude",
      window: "session",
      wakeAt: later(1),
      parked: true,
      attempts: 0,
      loops: 0,
    });
    await t.run();
    expect(t.started).toEqual(["APP-1"]);
  });

  it("starts nothing by itself in a basked project", async () => {
    const t = await dispatchSetup([{ id: "APP-1" }]);
    t.heart.economy.setEat("app", "paused", "bask");
    await t.run();
    expect(t.started).toEqual([]);
    expect(t.status("APP-1")).toBe("ready");
  });

  it("lets an eat start every Ready card of the project whatever its risk", async () => {
    const t = await dispatchSetup([{ id: "APP-1", risk: "high" }]);
    t.settings.update({ quality: { approvalRisks: [] } });
    await t.run();
    expect(t.started).toEqual([]);
    t.heart.economy.setEat("app", "eating", null);
    await t.run();
    expect(t.started).toEqual(["APP-1"]);
  });
});

describe("quota read while work runs (boros#1300)", () => {
  const T0 = Date.parse("2026-12-18T10:00:00Z");
  const iso = (ms: number) => new Date(ms).toISOString();
  const reading = (): QuotaReading => ({
    session: { usedPct: 30, windowMinutes: 300, resetsAt: iso(T0 + 3 * 3_600_000) },
    weekly: null,
  });

  /** One Ready card, APP-1, whose fang's turn hangs; a fake reader that notes how many sessions existed at each read. */
  function runningSetup() {
    let clock = T0;
    const sessionsAtRead: number[] = [];
    const t = setup(
      {
        respond: () => report("done", { lessons: [] }),
        hang: (opts) => opts.level === "executor",
        quotaReading: () => {
          sessionsAtRead.push(t.fake.sessions.length);
          return reading();
        },
      },
      undefined,
      { now: () => new Date(clock) },
    );
    t.backend.cards.set(
      "app/APP-1",
      Card.parse({ ...newCard("APP-1"), project: "app", status: "ready", createdAt: "2026-12-01T00:00:00Z" }),
    );
    return {
      ...t,
      sessionsAtRead,
      advance: (ms: number) => {
        clock += ms;
      },
      bite: () => t.heart.command("app", "bite", "APP-1"),
      fangRunning: () => t.heart.runner.turnsRunning().length === 1,
    };
  }

  it("reads the quota of a card's runtime before the card starts, without a model call", async () => {
    const t = runningSetup();
    await t.bite();
    await until(t.fangRunning);
    expect(t.fangRunning()).toBe(true);
    expect(t.fake.quotaReads).toBe(1);
    expect(t.sessionsAtRead).toEqual([0]);
    expect(t.heart.usage.get("fake").session.usedPct).toBe(30);
  });

  it("reads the quota before a review resumes on a runtime whose reading is unknown", async () => {
    const t = runningSetup();
    const project = t.heart.projects.get("app");
    const card = t.backend.cards.get("app/APP-1") as Card;
    t.heart.launch(project, { ...card, status: "review" });
    await until(() => t.fake.quotaReads > 0);
    expect(t.fake.quotaReads).toBe(1);
    expect(t.sessionsAtRead).toEqual([0]);
  });

  it("reads a running card's runtime on the tick once its reading is older than the max age", async () => {
    const t = runningSetup();
    await t.bite();
    await until(t.fangRunning);
    expect(t.fake.quotaReads).toBe(1);
    t.advance(6 * 60_000);
    await t.heart.tick();
    await until(() => t.fake.quotaReads === 2);
    expect(t.fake.quotaReads).toBe(2);
  });

  it("does not read a running card's runtime while its reading is fresh", async () => {
    const t = runningSetup();
    await t.bite();
    await until(t.fangRunning);
    expect(t.fake.quotaReads).toBe(1);
    t.advance(2 * 60_000);
    await t.heart.tick();
    expect(t.fake.quotaReads).toBe(1);
  });

  it("abandons a read that never answers at the timeout, and the tick completes", async () => {
    let clock = T0;
    const t = setup({ respond: () => report("done", { lessons: [] }) }, undefined, {
      now: () => new Date(clock),
    });
    t.settings.update({ feast: { quotaReadTimeoutSeconds: 0.05 } });
    let reads = 0;
    t.fake.readQuota = () => {
      reads++;
      return new Promise<QuotaReading>(() => {});
    };
    t.heart.economy.setEat("app", "paused", "usage");
    clock += 6 * 60_000;
    await t.heart.tick();
    await until(() => t.logged.some((l) => l.includes("quota reader of fake failed")));
    expect(reads).toBe(1);
    expect(
      t.logged.some((l) => l.includes("quota reader of fake failed") && l.includes("did not answer")),
    ).toBe(true);
  });
});

describe("codex quota read while it matters (boros#1349)", () => {
  const T0 = Date.parse("2026-12-18T10:00:00Z");
  const iso = (ms: number) => new Date(ms).toISOString();
  const machine: MachineProbe = {
    freeDiskGb: () => 10,
    git: async () => "a".repeat(40),
    tail: async () => "",
  };

  /**
   * One Ready card, APP-1, implemented on the fake runtime, with codex enabled beside it and in routing's chains: the
   * fang's fallback, the reviewer, and the head's fallback. Codex's session window was read used up at T0 and resets
   * two minutes later.
   */
  function codexSetup(
    codexReader: () => QuotaReading,
    fakeReader?: () => QuotaReading,
    opts: { card: boolean } = { card: true },
  ) {
    let clock = T0;
    const script: FakeScript = {
      respond: () => report("done", { lessons: [] }),
      hang: (opts) => opts.level === "executor",
      ...(fakeReader ? { quotaReading: fakeReader } : {}),
    };
    const t = setup(script, undefined, { now: () => new Date(clock) });
    const codexSessionsAtRead: number[] = [];
    const codex = new FakeAdapter({
      ...script,
      quotaReading: () => {
        codexSessionsAtRead.push(t.fake.sessions.length + codex.sessions.length);
        return codexReader();
      },
    });
    stopHeart();
    const heart = new Heart({ ...t.heart.d, adapters: { fake: t.fake, codex }, isolated: () => true });
    replaceHeart(heart);
    t.settings.update({
      runtimes: { codex: { enabled: true } },
      roles: {
        head: [
          { runtime: "fake", tier: "reasoning" },
          { runtime: "codex", tier: "reasoning" },
        ],
        fang: [
          { runtime: "fake", tier: "standard" },
          { runtime: "codex", tier: "standard" },
        ],
        chew: [
          { runtime: "codex", tier: "reasoning" },
          { runtime: "fake", tier: "reasoning" },
        ],
      },
      quality: { approvalRisks: [] },
    });
    heart.usage.onRateLimit("codex", {
      type: "rate_limit",
      window: "session",
      windowMinutes: 300,
      utilization: 1,
      resetsAt: iso(T0 + 2 * 60_000),
      rejected: false,
      source: "quota_reader",
    });
    if (opts.card)
      t.backend.cards.set(
        "app/APP-1",
        Card.parse({
          ...newCard("APP-1"),
          project: "app",
          status: "ready",
          createdAt: "2026-12-01T00:00:00Z",
        }),
      );
    return {
      ...t,
      heart,
      codex,
      codexSessionsAtRead,
      /** How routing may use codex for APP-1's risk in this role: picked, a usable fallback, or not at all. */
      codexIn: (role: "head" | "fang" | "chew") => {
        const cell = resolveCell(t.settings.get(), role, "low", { isolated: () => true });
        const link = cell.chain.find((l) => l.runtime === "codex");
        return link && link.rules.length === 0 ? link.state : "unusable";
      },
      advance: (ms: number) => {
        clock += ms;
      },
      economy: async () => {
        const tool = inspectorTools({ ...heart.inspectorContext(null), machine }).find(
          (x) => x.name === "inspect_economy",
        );
        return JSON.parse((await tool?.handler({})) ?? "{}") as {
          quota: Array<{
            runtime: string;
            session: { utilizationPct: number | null; readAt: string | null; unknownSince?: string };
            readerFailure?: { cause: string; at: string };
          }>;
        };
      },
    };
  }

  const freshWindow = (): QuotaReading => ({
    session: { usedPct: 4, windowMinutes: 300, resetsAt: iso(T0 + 5 * 3_600_000) },
    weekly: null,
  });

  it("reads codex before a card starts once its session window expired, and replaces the stored reading", async () => {
    const t = codexSetup(freshWindow);
    expect(t.codexIn("fang")).toBe("fallback");
    expect(t.codexIn("chew")).toBe("picked");
    // Three minutes on: the reading is younger than quotaReadMaxAgeMinutes, but its window reset a minute ago.
    t.advance(3 * 60_000);
    expect(t.heart.usage.get("codex").session.unknownSince).toBe(iso(T0 + 2 * 60_000));
    await t.heart.command("app", "bite", "APP-1");
    await until(() => t.heart.runner.turnsRunning().length === 1);
    expect(t.codex.quotaReads).toBe(1);
    expect(t.codexSessionsAtRead).toEqual([0]);
    const session = t.heart.usage.get("codex").session;
    expect(session.usedPct).toBe(4);
    expect(session.readAt).toBe(iso(T0 + 3 * 60_000));
    expect(session.unknownSince).toBeNull();
  });

  it("shows the codex reader failure with its cause and time in inspect_economy and the status, keeping the previous reading", async () => {
    const t = codexSetup(() => {
      throw new Error("codex app-server did not answer in 20000 ms");
    });
    t.advance(3 * 60_000);
    await t.heart.readQuotasBeforeStart();
    expect(t.codex.quotaReads).toBe(1);
    const codex = (await t.economy()).quota.find((q) => q.runtime === "codex");
    expect(codex?.readerFailure).toEqual({
      cause: "codex app-server did not answer in 20000 ms",
      at: iso(T0 + 3 * 60_000),
    });
    // The previous reading is kept as it was: read at T0, its window expired since.
    expect(codex?.session.readAt).toBe(iso(T0));
    expect(codex?.session.unknownSince).toBe(iso(T0 + 2 * 60_000));
    expect(t.heart.machineStatus()).toContain(
      `Quota: the codex quota reader failed at ${iso(T0 + 3 * 60_000)}: codex app-server did not answer in 20000 ms (boros keeps the reading of ${iso(T0)}).`,
    );
  });

  it("clears the reader failure from the economy view once a read succeeds", async () => {
    let failing = true;
    const t = codexSetup(() => {
      if (failing) throw new Error("codex: command not found");
      return freshWindow();
    });
    t.advance(3 * 60_000);
    await t.heart.readQuotasBeforeStart();
    expect((await t.economy()).quota.find((q) => q.runtime === "codex")?.readerFailure).toBeDefined();
    failing = false;
    t.advance(6 * 60_000);
    await t.heart.readQuotasBeforeStart();
    const codex = (await t.economy()).quota.find((q) => q.runtime === "codex");
    expect(codex?.readerFailure).toBeUndefined();
    expect(codex?.session.utilizationPct).toBe(4);
    expect(t.heart.machineStatus() ?? "").not.toContain("quota reader failed");
  });

  it("reads every runtime routing may choose before a start, whether or not it has working sessions", async () => {
    const fakeReading = (): QuotaReading => ({
      session: { usedPct: 10, windowMinutes: 300, resetsAt: iso(T0 + 4 * 3_600_000) },
      weekly: null,
    });
    const t = codexSetup(freshWindow, fakeReading);
    // Codex is the fang's and the head's fallback and the reviewer; fake implements.
    expect(t.codexIn("fang")).toBe("fallback");
    expect(t.codexIn("head")).toBe("fallback");
    expect(t.codexIn("chew")).toBe("picked");
    t.advance(3 * 60_000);
    // Nothing runs on either runtime yet: both are read before APP-1 starts.
    await t.heart.command("app", "bite", "APP-1");
    await until(() => t.heart.runner.turnsRunning().length === 1);
    expect(t.fake.quotaReads).toBe(1);
    expect(t.codex.quotaReads).toBe(1);
    // A fang now works on the fake runtime and nothing on codex: a later start reads both again once they aged.
    t.advance(6 * 60_000);
    await t.heart.readQuotasBeforeStart();
    expect(t.fake.quotaReads).toBe(2);
    expect(t.codex.quotaReads).toBe(2);
  });

  it("reads a runtime again on the next tick once its stored window reset, with nothing running on it", async () => {
    // No card: nothing starts, so only the tick's own read can read codex.
    const t = codexSetup(freshWindow, undefined, { card: false });
    await t.heart.tick();
    expect(t.codex.quotaReads).toBe(0);
    // The reset passed a minute ago: the reading is three minutes old, younger than the max age.
    t.advance(3 * 60_000);
    await t.heart.tick();
    await until(() => t.codex.quotaReads === 1);
    await until(() => t.heart.usage.get("codex").session.usedPct === 4);
    expect(t.codex.quotaReads).toBe(1);
    // The new reading is current: the next tick does not read again.
    await new Promise((r) => setTimeout(r, 20));
    t.advance(60_000);
    await t.heart.tick();
    expect(t.codex.quotaReads).toBe(1);
  });

  it("starts a card only once the tick's read of an expired codex reading has answered", async () => {
    const t = codexSetup(freshWindow, undefined, { card: false });
    const gate: { answer?: () => void } = {};
    t.codex.readQuota = () =>
      new Promise<QuotaReading>((resolve) => {
        gate.answer = () => resolve(freshWindow());
      });
    t.advance(3 * 60_000);
    // The tick starts codex's read in the background; it has not answered yet.
    await t.heart.tick();
    await until(() => gate.answer !== undefined);
    t.backend.cards.set(
      "app/APP-1",
      Card.parse({ ...newCard("APP-1"), project: "app", status: "ready", createdAt: "2026-12-01T00:00:00Z" }),
    );
    await t.heart.command("app", "bite", "APP-1");
    // Without waiting for the read, the fang starts within a few seconds; it must still wait for the answer.
    const deadline = Date.now() + 5_000;
    await until(() => t.fake.sessions.length > 0 || Date.now() > deadline);
    expect(t.fake.sessions).toHaveLength(0);
    expect(t.heart.usage.get("codex").session.usedPct).toBeNull();
    gate.answer?.();
    await until(() => t.heart.runner.turnsRunning().length === 1);
    expect(t.heart.usage.get("codex").session.usedPct).toBe(4);
  });

  it("masks a credential in a reader's error before the status and the economy view show it", async () => {
    const token = `sk-proj-${"a1B2".repeat(8)}`;
    const t = codexSetup(() => {
      throw new Error(`codex app-server refused: invalid api key ${token}`);
    });
    t.advance(3 * 60_000);
    await t.heart.readQuotasBeforeStart();
    const failure = (await t.economy()).quota.find((q) => q.runtime === "codex")?.readerFailure;
    expect(failure?.cause).toBe("codex app-server refused: invalid api key [REDACTED OPENAI KEY]");
    expect(t.heart.machineStatus()).toContain("[REDACTED OPENAI KEY]");
    expect(t.heart.machineStatus()).not.toContain(token);
    expect(t.logged.join("\n")).not.toContain(token);
    expect(t.db.all<{ value: string }>("SELECT value FROM kv").some((r) => r.value.includes(token))).toBe(
      false,
    );
  });

  it("inspects a runtime known only by its failing boot read without writing to the database", async () => {
    const t = codexSetup(freshWindow, undefined, { card: false });
    t.db.run("DELETE FROM usage WHERE runtime = 'codex'");
    t.db.run("DELETE FROM kv WHERE key = 'usage.plan.codex'");
    const heart = new Heart({ ...t.heart.d });
    stopHeart();
    replaceHeart(heart);
    t.codex.readQuota = async () => {
      throw new Error("codex: command not found");
    };
    await heart.readQuotas(true);
    expect(t.db.kvGet("usage.plan.codex")).toBeNull();
    const dump = () =>
      JSON.stringify([
        t.db.all("SELECT key, value FROM kv ORDER BY key"),
        t.db.all("SELECT * FROM usage ORDER BY rowid"),
      ]);
    const before = dump();
    const tool = inspectorTools({ ...heart.inspectorContext(null), machine }).find(
      (x) => x.name === "inspect_economy",
    );
    const view = JSON.parse((await tool?.handler({})) ?? "{}") as {
      quota: Array<{
        runtime: string;
        session: { readAt: string | null };
        readerFailure?: { cause: string };
      }>;
    };
    expect(dump()).toBe(before);
    const codex = view.quota.find((q) => q.runtime === "codex");
    expect(codex?.readerFailure?.cause).toBe("codex: command not found");
    expect(codex?.session.readAt).toBeNull();
  });

  it("reads codex again before a start when the read under way began before the reset and answered the old window", async () => {
    const t = codexSetup(freshWindow, undefined, { card: false });
    const gate: { answer?: () => void } = {};
    let reads = 0;
    t.codex.readQuota = () => {
      reads++;
      if (reads > 1) return Promise.resolve(freshWindow());
      return new Promise<QuotaReading>((resolve) => {
        gate.answer = () =>
          resolve({
            session: { usedPct: 100, windowMinutes: 300, resetsAt: iso(T0 + 2 * 60_000) },
            weekly: null,
          });
      });
    };
    // A read starts a minute before the reset and is still unanswered a minute after it.
    t.advance(60_000);
    const early = t.heart.readQuotaOf("codex", false);
    t.advance(2 * 60_000);
    // The first tick after the reset and the read before a start both find that read under way.
    await t.heart.tick();
    const beforeStart = t.heart.readQuotasBeforeStart();
    expect(reads).toBe(1);
    // The old window comes back: the before-start read is over only once codex was read again.
    gate.answer?.();
    await early;
    await beforeStart;
    expect(reads).toBe(2);
    expect(t.heart.usage.get("codex").session).toMatchObject({ usedPct: 4, unknownSince: null });
  });

  it("names in the status when the kept reading was read, not when its reset cleared the window's use", async () => {
    const t = codexSetup(
      () => {
        throw new Error("codex app-server ended without answering");
      },
      undefined,
      { card: false },
    );
    // boros made a call on codex in the window, so the tick's reset check clears its use at T0 + 3 min.
    t.db.run(
      `INSERT INTO llm_calls (semconv_version, at, provider, runtime, request_model, input_tokens, output_tokens,
         cache_read_input_tokens, cache_creation_input_tokens, cache_creation_1h_input_tokens, web_search_requests,
         session_id, phase, attempt, source, price_table_version)
       VALUES ('v', ?, 'p', 'codex', 'm', 1, 1, 0, 0, 0, 0, 's', 'review', 1, 'call', 'v')`,
      iso(T0 + 60_000),
    );
    t.advance(3 * 60_000);
    t.heart.usage.checkResets();
    expect(t.heart.usage.get("codex").at).toBe(iso(T0 + 3 * 60_000));
    await t.heart.readQuotasBeforeStart();
    expect(t.codex.quotaReads).toBe(1);
    expect(t.heart.machineStatus()).toContain(`(boros keeps the reading of ${iso(T0)}).`);
    const codex = (await t.economy()).quota.find((q) => q.runtime === "codex");
    expect(codex?.session.readAt).toBe(iso(T0));
  });
});

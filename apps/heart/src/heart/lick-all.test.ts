import { join } from "node:path";
import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { chatSays, newCard, replaceHeart, setup, stopHeart, until } from "../../test/heart-setup";
import type { CardsBackend } from "../core/backend";
import { Heart } from "../heart";
import { createApp } from "../server/app";

afterEach(stopHeart);

describe("lick all: an interview queue over the backlog (ADR 0030)", () => {
  const block = (action: unknown) => `\`\`\`boros-action\n${JSON.stringify(action)}\n\`\`\``;
  const judged = (...ids: string[]) =>
    `Judged.\n\`\`\`boros-judgement\n${JSON.stringify({
      answers: ids.map((id) => ({
        id,
        verdict: "decide",
        choice: "SQLite",
        rationale: "built in",
        confidence: "high",
        reversalCost: "low",
        door: "two-way",
      })),
    })}\n\`\`\``;
  const asks = (card: string, questions: Array<{ id: string; text: string }>) =>
    `Questions about ${card}.\n\`\`\`boros-questions\n${JSON.stringify({
      groups: [
        {
          title: card,
          questions: questions.map((q) => ({
            ...q,
            options: [{ label: "SQLite" }, { label: "Postgres" }],
            recommended: 0,
            reason: "simplest",
          })),
        },
      ],
    })}\n\`\`\``;
  const isJudge = (o: { instructions: string }) => o.instructions.includes("You are the boros judge");

  /**
   * A project whose heads answer "lick APP-n" as `behaviour` says: "idle" replies and waits, "ask" asks a question the
   * judge answers and then promotes the card, "irreducible" asks a question only the user can answer.
   */
  function lickSetup(behaviour: "idle" | "ask" | "irreducible" = "idle") {
    const licked: string[] = [];
    const env = setup({
      respond: (opts, text) => {
        if (isJudge(opts)) return judged("db");
        if (opts.level !== "planner") return "ok";
        const lick = /lick (APP-\d+): [^\n]*$/.exec(text);
        if (lick) {
          const id = lick[1] as string;
          licked.push(id);
          if (behaviour === "ask") return asks(id, [{ id: "db", text: `Which database for ${id}?` }]);
          if (behaviour === "irreducible")
            return asks(id, [{ id: "key", text: `Provide the production API key for ${id} now?` }]);
          return "Let us talk about it.";
        }
        const answered = /Which database for (APP-\d+)\?: SQLite/.exec(text);
        if (answered)
          return `Summary.\n${block({
            action: "promote_card",
            card: answered[1],
            fields: { risk: "low", writeScope: ["src/**"], acceptance: ["it works"], tokenBudget: 300000 },
          })}`;
        return "ok";
      },
    });
    const backlog = (n: number, extra: Partial<Card> = {}) => {
      const id = `APP-${n}`;
      env.backend.cards.set(
        `app/${id}`,
        Card.parse({
          ...newCard(id),
          project: "app",
          status: "backlog",
          backlog: "near-term",
          writeScope: [],
          acceptance: [],
          description: "Later.",
          createdAt: `2026-01-${String(n).padStart(2, "0")}T00:00:00Z`,
          ...extra,
        }),
      );
    };
    const view = () => env.heart.interviews.view("app");
    const states = () => view()?.entries.map((e) => `${e.card}:${e.state}`) ?? [];
    const openChats = () =>
      env.heart.sessions.chats
        .open("app")
        .filter((c) => c.info.kind === "card")
        .map((c) => c.info.cardId);
    const settle = async () => {
      await env.heart.interviews.idle();
      await new Promise((r) => setTimeout(r, 20));
      await env.heart.interviews.idle();
    };
    return { ...env, licked, backlog, view, states, openChats, settle };
  }

  it("opens the first cards in backlog order as card chats and queues the rest", async () => {
    const t = lickSetup();
    t.settings.update({ interview: { maxParallel: { autonomous: 3 } } });
    for (let n = 1; n <= 10; n++) t.backlog(n);
    // The backlog sequence goes before age.
    t.backlog(9, { description: "Do it first.\n\nOrder 1 of the backlog sequence." });
    t.backlog(7, { description: "Order 2 of the backlog sequence" });

    const reply = await t.heart.command("app", "lick", "all");
    await t.settle();
    expect(reply).toContain("10 near-term backlog card(s), 3 at a time (autonomous)");
    expect(t.openChats()).toEqual(["APP-9", "APP-7", "APP-1"]);
    expect(
      t
        .view()
        ?.entries.filter((e) => e.state === "queued")
        .map((e) => e.card),
    ).toEqual(["APP-2", "APP-3", "APP-4", "APP-5", "APP-6", "APP-8", "APP-10"]);
    await until(() => t.licked.length === 3);
    const chat = t.heart.sessions.chats.forCard("app", "APP-9");
    expect(chatSays(t.heart, chat?.sessionId ?? "", "lick APP-9: Card APP-9")).toBe(true);
    expect(t.heart.sessions.get(chat?.sessionId ?? "")?.chatMode).toBe("autonomous");
  });

  it("opens no next interview while a self-update is due (FIX-46)", async () => {
    const t = lickSetup();
    t.settings.update({ interview: { maxParallel: { autonomous: 1 } } });
    // No batch window (FIX-75): the merge makes the update due at once.
    t.settings.update({ scheduler: { updateBatchMinutes: 0 } });
    t.backlog(1);
    t.backlog(2);
    await t.heart.command("app", "lick", "all");
    await t.settle();
    expect(t.states()).toEqual(["APP-1:open", "APP-2:queued"]);
    // A merge into boros's own checkout makes an update due (never run here: no tick follows).
    t.heart.updater.merged({
      slug: "boros",
      name: "boros",
      repos: [{ name: "boros", path: t.paths.repo, github: "me/boros" }],
    });
    t.heart.interviews.drop("app", "APP-1");
    await t.settle();
    expect(t.states()).toEqual(["APP-2:queued"]);
    expect(t.view()?.held).toBe("boros is updating itself");
  });

  it("queues the near-term lane by default and only the long-term lane when asked", async () => {
    const t = lickSetup();
    t.backlog(1);
    t.backlog(2, { backlog: "long-term" });
    await t.heart.command("app", "lick", "all");
    await t.settle();
    expect(t.states()).toEqual(["APP-1:open"]);
    t.heart.interviews.drop("app", "APP-1");
    await t.settle();
    expect(t.view()).toBeNull();

    await t.heart.command("app", "lick", "all long-term");
    await t.settle();
    expect(t.states()).toEqual(["APP-2:open"]);
  });

  it("leaves out cards that already have an open chat and cards created after it started", async () => {
    const t = lickSetup();
    t.settings.update({ interview: { maxParallel: { autonomous: 1 } } });
    t.backlog(1);
    t.backlog(2);
    await t.heart.openCardChat("app", "APP-1", "lick APP-1: Card APP-1");
    await t.heart.command("app", "lick", "all");
    t.backlog(3);
    await t.settle();
    expect(t.states()).toEqual(["APP-2:open"]);
    t.heart.interviews.drop("app", "APP-2");
    await t.settle();
    expect(t.view()).toBeNull();
    expect(t.openChats()).toEqual(["APP-1"]);
  });

  it("lets the judge answer, records the decision, promotes the card and opens the next one", async () => {
    const t = lickSetup("ask");
    t.settings.update({ interview: { maxParallel: { autonomous: 1 } } });
    t.backlog(1);
    t.backlog(2);
    await t.heart.command("app", "lick", "all");
    await until(() => t.backend.cards.get("app/APP-2")?.status === "ready");
    await t.settle();

    expect(t.backend.cards.get("app/APP-1")?.status).toBe("ready");
    expect(t.heart.decisions.list("app", "interview").map((d) => [d.choice, d.status])).toEqual([
      ["SQLite", "provisional"],
      ["SQLite", "provisional"],
    ]);
    const first = t.heart.sessions.chats.latestForCard("app", "APP-1");
    expect(first?.info.archivedAt).not.toBeNull();
    expect(t.openChats()).toEqual([]);
    expect(t.view()).toBeNull();
    expect(t.heart.notifier.list().map((n) => n.event)).not.toContain("head.question");
  });

  it("sends the lick all's summary when it ends: outcomes, judge decisions and the Ready queue (UI-35)", async () => {
    const t = lickSetup("ask");
    t.settings.update({ interview: { maxParallel: { autonomous: 1 } } });
    t.backlog(1);
    t.backlog(2);
    await t.heart.command("app", "lick", "all");
    await until(() => t.heart.notifier.list().some((n) => n.event === "lick.finished"));
    const url = t.heart.notifier.list().find((n) => n.event === "lick.finished")?.url ?? "";
    const id = Number(/^\/p\/app\/runs\/(\d+)$/.exec(url)?.[1]);
    const summary = await t.heart.runs.summary("app", id);
    expect(summary?.interviewed.map((i) => [i.card, i.outcome])).toEqual([
      ["APP-1", "promoted"],
      ["APP-2", "promoted"],
    ]);
    expect(summary?.decisions.map((d) => [d.choice, d.item?.kind])).toEqual([
      ["SQLite", "decision"],
      ["SQLite", "decision"],
    ]);
    expect(summary?.ready.map((c) => c.card)).toEqual(["APP-1", "APP-2"]);
    expect(summary?.failures).toEqual([]);
  });

  it("opens the next card when an interview's card is cancelled or the user archives its chat", async () => {
    const t = lickSetup();
    t.settings.update({ interview: { maxParallel: { autonomous: 1 } } });
    for (let n = 1; n <= 3; n++) t.backlog(n);
    await t.heart.command("app", "lick", "all");
    await t.settle();
    expect(t.openChats()).toEqual(["APP-1"]);

    const card = t.backend.cards.get("app/APP-1") as Card;
    t.backend.cards.set("app/APP-1", { ...card, status: "cancelled" });
    await t.heart.cards(t.heart.projects.get("app"));
    await t.settle();
    expect(t.openChats()).toEqual(["APP-2"]);

    t.heart.archiveChat(t.heart.sessions.chats.forCard("app", "APP-2")?.sessionId ?? "");
    await t.settle();
    expect(t.openChats()).toEqual(["APP-3"]);
    expect(t.states()).toEqual(["APP-3:open"]);
  });

  it("frees the slot of an interview waiting for the user, keeps its chat open and counts it", async () => {
    const t = lickSetup("irreducible");
    t.settings.update({ interview: { maxParallel: { autonomous: 1 } } });
    t.backlog(1);
    t.backlog(2);
    await t.heart.command("app", "lick", "all");
    await until(() => t.licked.length === 2);
    await t.settle();
    expect(t.states()).toEqual(["APP-1:waiting", "APP-2:waiting"]);
    expect(t.openChats()).toEqual(["APP-1", "APP-2"]);
    expect(t.heart.interviews.waitingCount()).toBe(2);
    const { app } = createApp({
      heart: t.heart,
      settings: t.settings,
      passkeys: { valid: () => true, elevated: () => false } as never,
      uiDist: join(t.root, "no-ui"),
      settingsRepo: t.paths.settingsRepo,
    });
    expect(await (await app.request("/api/state")).json()).toMatchObject({ interviewsWaiting: 2 });
  });

  it("moves a skipped card to the end once and takes it out when skipped again", async () => {
    const t = lickSetup();
    t.settings.update({ interview: { maxParallel: { autonomous: 1 } } });
    for (let n = 1; n <= 3; n++) t.backlog(n);
    await t.heart.command("app", "lick", "all");
    await t.settle();

    t.heart.interviews.skip("app", "APP-2");
    expect(t.states()).toEqual(["APP-1:open", "APP-3:queued", "APP-2:queued"]);
    t.heart.interviews.skip("app", "APP-1");
    await t.settle();
    expect(t.states()).toEqual(["APP-3:open", "APP-2:queued", "APP-1:queued"]);
    expect(t.openChats()).toEqual(["APP-3"]);
    t.heart.interviews.skip("app", "APP-2");
    expect(t.states()).toEqual(["APP-3:open", "APP-1:queued"]);
  });

  it("stops opening interviews on lick stop and ends when the open ones end", async () => {
    const t = lickSetup();
    t.settings.update({ interview: { maxParallel: { autonomous: 2 } } });
    for (let n = 1; n <= 4; n++) t.backlog(n);
    const chat = t.heart.head("app");
    await t.heart.chat(chat.id, "lick all");
    await t.settle();
    expect(chatSays(t.heart, chat.id, "4 near-term backlog card(s)")).toBe(true);

    await t.heart.chat(chat.id, "lick stop");
    expect(chatSays(t.heart, chat.id, "no new interview opens")).toBe(true);
    t.heart.interviews.drop("app", "APP-1");
    await t.settle();
    expect(t.states()).toEqual(["APP-2:open"]);
    expect(t.view()?.state).toBe("stopping");
    t.heart.interviews.drop("app", "APP-2");
    await t.settle();
    expect(t.view()).toBeNull();
    expect(t.openChats()).toEqual([]);
  });

  it("sends `lick <ID>` to the head, not to the queue", async () => {
    const t = lickSetup();
    t.backlog(1);
    const chat = t.heart.head("app");
    await t.heart.chat(chat.id, "lick APP-1: Card APP-1");
    expect(t.licked).toEqual(["APP-1"]);
    expect(t.view()).toBeNull();
  });

  it("keeps the queue, its order, skips and open interviews across a restart and continues", async () => {
    const t = lickSetup();
    t.settings.update({ interview: { maxParallel: { autonomous: 1 } } });
    for (let n = 1; n <= 3; n++) t.backlog(n);
    await t.heart.command("app", "lick", "all");
    await t.settle();
    t.heart.interviews.skip("app", "APP-2");
    await until(() => t.licked.length === 1);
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
    });
    replaceHeart(restarted);
    await restarted.recover();
    await restarted.resumeInterviews();
    // The continue turn runs in the background; idle() waits for it.
    await restarted.idle();
    expect(restarted.interviews.view("app")?.entries.map((e) => `${e.card}:${e.state}:${e.skips}`)).toEqual([
      "APP-1:open:0",
      "APP-3:queued:0",
      "APP-2:queued:1",
    ]);
    const chat = restarted.sessions.chats.forCard("app", "APP-1")?.sessionId ?? "";
    expect(restarted.sessions.isLive(chat)).toBe(true);
    expect(chatSays(restarted, chat, "lick APP-1")).toBe(true);
    expect(chatSays(restarted, chat, "boros restarted during this interview")).toBe(true);

    restarted.interviews.drop("app", "APP-1");
    await restarted.interviews.idle();
    await new Promise((r) => setTimeout(r, 20));
    await restarted.interviews.idle();
    expect(restarted.sessions.chats.forCard("app", "APP-3")).toBeDefined();
  });

  it("opens no interview while the session window is at the stop, and opens it when it drops", async () => {
    const t = lickSetup();
    t.backlog(1);
    const reading = (utilization: number | null) =>
      t.heart.usage.onRateLimit("fake", {
        type: "rate_limit",
        window: "session",
        windowMinutes: 300,
        utilization,
        resetsAt: new Date(Date.now() + 3_600_000).toISOString(),
        rejected: false,
        source: "test",
      });
    reading(0.95);
    await t.heart.command("app", "lick", "all");
    await t.settle();
    expect(t.states()).toEqual(["APP-1:queued"]);
    expect(t.view()?.held).toContain("95%");

    reading(null);
    await t.heart.tick();
    await t.settle();
    expect(t.states()).toEqual(["APP-1:open"]);
  });

  it("keeps fewer interviews open in manual mode and switches the whole queue", async () => {
    const t = lickSetup();
    expect(t.settings.get().interview.maxParallel).toEqual({ autonomous: 5, manual: 3 });
    for (let n = 1; n <= 6; n++) t.backlog(n);
    await t.heart.command("app", "lick", "all");
    await t.settle();
    expect(t.openChats()).toHaveLength(5);

    t.heart.interviews.setMode("app", "manual");
    const open = t.heart.sessions.chats.forCard("app", "APP-1")?.sessionId ?? "";
    expect(t.heart.sessions.get(open)?.chatMode).toBe("manual");
    expect(t.view()?.maxParallel).toBe(3);
    t.heart.interviews.drop("app", "APP-1");
    await t.settle();
    expect(t.openChats()).toHaveLength(4);
  });
});

describe("lick all when a head action fails (FIX-25)", () => {
  const promote = (card: string) =>
    `Summary.\n\`\`\`boros-action\n${JSON.stringify({
      action: "promote_card",
      card,
      fields: { risk: "low", writeScope: ["src/**"], acceptance: ["it works"], tokenBudget: 300000 },
    })}\n\`\`\``;

  /**
   * Heads promote the card on `lick` and again on every retry; promoting fails while `failing.left` is above zero
   * (each failed attempt counts it down; -1 fails forever). `heard` keeps the retry messages heads received.
   */
  function failingSetup(failures: number) {
    const failing = { left: failures };
    const heard: string[] = [];
    const env = setup({
      respond: (opts, text) => {
        if (opts.level !== "planner") return "ok";
        const lick = /lick (APP-\d+): [^\n]*$/.exec(text);
        if (lick) return promote(lick[1] as string);
        const retry = /Action promote_card failed: [\s\S]*\(retry \d+ of \d+\)\.$/.exec(text);
        if (retry) {
          heard.push(retry[0]);
          const card = /refused (APP-\d+)/.exec(retry[0])?.[1];
          return card ? promote(card) : "ok";
        }
        return "ok";
      },
    });
    const update = env.backend.updateCard.bind(env.backend);
    env.backend.updateCard = async (...args: Parameters<CardsBackend["updateCard"]>) => {
      if (failing.left !== 0) {
        if (failing.left > 0) failing.left--;
        throw new Error(`GitHub refused ${args[1].id}`);
      }
      return update(...args);
    };
    for (let n = 1; n <= 2; n++)
      env.backend.cards.set(
        `app/APP-${n}`,
        Card.parse({
          ...newCard(`APP-${n}`),
          project: "app",
          status: "backlog",
          backlog: "near-term",
          writeScope: [],
          acceptance: [],
          createdAt: `2026-01-0${n}T00:00:00Z`,
        }),
      );
    env.settings.update({ interview: { maxParallel: { autonomous: 1 } } });
    const states = () => env.heart.interviews.view("app")?.entries.map((e) => `${e.card}:${e.state}`) ?? [];
    const status = (n: number) => env.backend.cards.get(`app/APP-${n}`)?.status;
    const chatOf = (card: string) => env.heart.sessions.chats.latestForCard("app", card)?.sessionId ?? "";
    return { ...env, failing, heard, states, status, chatOf };
  }

  it("sends the head its failed action's error in a new turn, and the retry promotes the card", async () => {
    const t = failingSetup(1);
    await t.heart.command("app", "lick", "all");
    await until(() => t.status(1) === "ready" && t.status(2) === "ready");
    await t.heart.idle();

    expect(t.heard).toHaveLength(1);
    expect(t.heard[0]).toContain("GitHub refused APP-1");
    expect(t.heard[0]).toContain("(retry 1 of 2)");
    expect(t.heart.interviews.view("app")).toBeNull();
  });

  it("gives up after the retries: the card leaves its slot, the next one opens and the digest says why", async () => {
    const t = failingSetup(3);
    await t.heart.command("app", "lick", "all");
    await until(() => t.status(2) === "ready");
    await t.heart.idle();

    // Two retries (the default), then no third one.
    expect(t.heard.filter((h) => h.includes("APP-1"))).toHaveLength(2);
    expect(t.heard[1]).toContain("(retry 2 of 2)");
    expect(t.status(1)).toBe("backlog");
    expect(t.states()).toEqual(["APP-1:waiting"]);
    expect(chatSays(t.heart, t.chatOf("APP-1"), "lick all moved on")).toBe(true);
    const digest = await t.heart.digestOf("app");
    const item = digest.items.find((i) => i.ref === "APP-1");
    expect(item?.kind).toBe("failure");
    expect(item?.detail).toContain("lick all gave up its interview");
    expect(item?.detail).toContain("GitHub refused APP-1");
  });

  it("follows the interview.actionRetries setting", async () => {
    const t = failingSetup(-1);
    t.settings.update({ interview: { actionRetries: 0 } });
    await t.heart.command("app", "lick", "all");
    await until(() => t.states().join() === "APP-1:waiting,APP-2:waiting");
    await t.heart.idle();
    expect(t.heard).toEqual([]);
  });

  it("frees the slot of an interview whose action waits for the user's confirmation", async () => {
    const env = setup({
      respond: (opts, text) => {
        if (opts.level !== "planner") return "ok";
        return /lick APP-\d+: [^\n]*$/.test(text)
          ? `Needs a release.\n\`\`\`boros-action\n${JSON.stringify({ action: "release", version: "v1.0.0", notes: "n" })}\n\`\`\``
          : "ok";
      },
    });
    for (let n = 1; n <= 2; n++)
      env.backend.cards.set(
        `app/APP-${n}`,
        Card.parse({
          ...newCard(`APP-${n}`),
          project: "app",
          status: "backlog",
          backlog: "near-term",
          writeScope: [],
          acceptance: [],
          createdAt: `2026-01-0${n}T00:00:00Z`,
        }),
      );
    env.settings.update({ interview: { maxParallel: { autonomous: 1 } } });
    await env.heart.command("app", "lick", "all");
    const states = () => env.heart.interviews.view("app")?.entries.map((e) => `${e.card}:${e.state}`) ?? [];
    await until(() => states().join() === "APP-1:waiting,APP-2:waiting");
    expect(env.heart.listPendingActions()).toHaveLength(2);
  });
});

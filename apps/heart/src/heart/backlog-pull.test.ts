import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { chatSays, git, newCard, setup, stopHeart, until } from "../../test/heart-setup";
import { PULL_ATTEMPTS, PULL_RETRY_MS } from "./backlog-pull";

afterEach(stopHeart);

const block = (action: unknown) => `\`\`\`boros-action\n${JSON.stringify(action)}\n\`\`\``;
const promote = (card: string, extra: Record<string, unknown> = {}) =>
  block({
    action: "promote_card",
    card,
    fields: {
      risk: "low",
      writeScope: [`src/${card}/**`],
      acceptance: ["it works"],
      tokenBudget: 300000,
      ...extra,
    },
  });
const asks = (card: string, id: string, text: string) =>
  `Questions about ${card}.\n\`\`\`boros-questions\n${JSON.stringify({
    groups: [
      {
        title: card,
        questions: [
          {
            id,
            text,
            options: [{ label: "SQLite" }, { label: "Postgres" }],
            recommended: 0,
            reason: "simplest",
          },
        ],
      },
    ],
  })}\n\`\`\``;
const judged = (id: string) =>
  `Judged.\n\`\`\`boros-judgement\n${JSON.stringify({
    answers: [
      {
        id,
        verdict: "decide",
        choice: "SQLite",
        rationale: "built in",
        confidence: "high",
        reversalCost: "low",
        door: "two-way",
      },
    ],
  })}\n\`\`\``;

/** The card a pull's opening message is about, or null for any other message. */
const pulled = (text: string): string | null =>
  /lick (APP-\d+): [^\n]*\n\nboros pulls/.exec(text)?.[1] ?? null;

/**
 * A heart whose project `app` holds near-term backlog cards to pull; `answer` is what a head says to a message (the
 * pull's brief, a judge's answers, the user's reply), undefined for "ok". Fangs keep working until the test ends.
 */
function pullSetup(answer: (text: string) => string | undefined = () => undefined) {
  const briefs: string[] = [];
  let clock = Date.parse("2026-12-20T12:00:00Z");
  const t = setup(
    {
      respond: (opts, text) => {
        if (opts.instructions.includes("You are the boros judge")) {
          const id = /"id":\s*"(\w+)"/.exec(text)?.[1] ?? "q";
          return judged(id);
        }
        if (opts.level !== "planner") return opts.level === "investigator" ? "ok" : "working";
        const card = pulled(text);
        if (card) briefs.push(card);
        return answer(text) ?? "ok";
      },
      hang: (opts) => opts.level !== "planner" && opts.level !== "investigator",
    },
    undefined,
    { now: () => new Date(clock) },
  );
  const project = t.heart.projects.get("app");
  const add = async (id: string, extra: Partial<Card> = {}) =>
    t.backend.createCard(
      project,
      Card.parse({
        ...newCard(id),
        project: "app",
        status: "backlog",
        backlog: "near-term",
        writeScope: [],
        acceptance: [],
        version: "v0.4",
        description: `Do ${id}.`,
        createdAt: "2026-12-01T00:00:00Z",
        ...extra,
      }),
    );
  const status = (id: string) => t.backend.cards.get(`app/${id}`)?.status;
  /** One tick of an eating project, then every pull it opened runs to its end. */
  const round = async () => {
    t.heart.economy.setEat("app", "eating", null);
    await t.heart.tick();
    await until(() => !t.heart.pullsRunning("app"));
    // Never heart.idle(): a Ready card's fang keeps working until the test ends.
    await new Promise((r) => setTimeout(r, 20));
  };
  const notes = async () => (await t.heart.digestOf("app")).items.map((i) => i.title);
  const advance = (ms: number) => {
    clock += ms;
  };
  return { ...t, project, briefs, add, status, round, notes, advance };
}

describe("near-term backlog cards reach Ready by themselves (boros#1558)", () => {
  it("promotes near-term cards in version order until none is left, including in the last version", async () => {
    const t = pullSetup();
    await t.add("APP-1", { writeScope: ["src/APP-1/**"], acceptance: ["one"], version: "v0.4" });
    await t.add("APP-2", {
      status: "ready",
      writeScope: ["src/APP-2/**"],
      acceptance: ["two"],
      version: "v0.5",
    });
    await t.add("APP-3", { writeScope: ["src/APP-3/**"], acceptance: ["three"], version: "v0.5" });
    // v0.5 is the last milestone and holds the open work: v0.4, lower, goes first.
    await t.round();
    expect(t.status("APP-1")).not.toBe("backlog");
    expect(t.status("APP-3")).toBe("backlog");
    // Then the last milestone's own near-term card, with no later wave to wait for.
    await t.round();
    expect(t.status("APP-3")).not.toBe("backlog");
  });

  it("promotes nothing in a basked or an eat-locked project", async () => {
    const t = pullSetup();
    t.settings.update({ selfConsumption: { mode: "on" } });
    await t.add("APP-1", { writeScope: ["src/APP-1/**"], acceptance: ["one"] });
    await t.add("APP-2");
    t.heart.economy.setEat("app", "paused", "user");
    await t.heart.tick();
    expect(t.status("APP-1")).toBe("backlog");
    t.settings.update({ feast: { eatLocked: ["app"] } });
    t.heart.economy.setEat("app", "eating", null);
    await t.heart.tick();
    expect([t.status("APP-1"), t.status("APP-2")]).toEqual(["backlog", "backlog"]);
    expect(t.briefs).toEqual([]);
  });

  it("closes a near-term card main already meets, with the commit as evidence", async () => {
    let commit = "";
    const t = pullSetup((text) =>
      pulled(text) === "APP-1"
        ? block({ action: "close_card", card: "APP-1", commit, reason: "main already has it" })
        : undefined,
    );
    commit = git(t.code, "rev-parse", "main").trim();
    await t.add("APP-1");
    await t.round();
    expect(t.status("APP-1")).toBe("done");
    expect(t.backend.comments.some((c) => c.card === "APP-1" && c.body.includes(commit))).toBe(true);
    expect(await t.notes()).toContain("APP-1 Card APP-1: closed as already done");
  });

  it("merges a near-term card that duplicates another card into it", async () => {
    const t = pullSetup((text) =>
      pulled(text) === "APP-2"
        ? `${block({ action: "update_card", card: "APP-1", reason: "APP-2 duplicates it", changes: { descriptionAppend: "Also what APP-2 asked." } })}\n${block({ action: "cancel_card", card: "APP-2", reason: "duplicate of APP-1" })}`
        : undefined,
    );
    await t.add("APP-1", { status: "ready", writeScope: ["src/APP-1/**"], acceptance: ["one"] });
    await t.add("APP-2");
    await t.round();
    expect(t.status("APP-2")).toBe("cancelled");
    expect(t.backend.cards.get("app/APP-1")?.description).toContain("Also what APP-2 asked.");
    expect(await t.notes()).toContain("APP-2 Card APP-2: merged into another card or cancelled");
  });

  it("refreshes a stale near-term card's text, scope and dependencies before it promotes it", async () => {
    const t = pullSetup((text) =>
      pulled(text) === "APP-2"
        ? promote("APP-2", { description: "Do APP-2 on the new API.", dependsOn: [] })
        : undefined,
    );
    await t.add("APP-1", { status: "cancelled" });
    await t.add("APP-2", { writeScope: ["old/**"], dependsOn: ["APP-1"] });
    await t.round();
    const card = t.backend.cards.get("app/APP-2");
    expect(card?.status).not.toBe("backlog");
    expect([card?.description, card?.writeScope, card?.dependsOn]).toEqual([
      "Do APP-2 on the new API.",
      ["src/APP-2/**"],
      [],
    ]);
  });

  it("plans and promotes a card that only lacks a write scope and criteria, without any interview", async () => {
    const t = pullSetup((text) => (pulled(text) === "APP-1" ? promote("APP-1") : undefined));
    await t.add("APP-1");
    await t.round();
    expect(t.status("APP-1")).not.toBe("backlog");
    expect(t.backend.cards.get("app/APP-1")?.writeScope).toEqual(["src/APP-1/**"]);
    expect(t.heart.decisions.list("app")).toEqual([]);
    expect(await t.notes()).toContain("APP-1 Card APP-1: planned and promoted");
    expect(t.backend.comments.some((c) => c.card === "APP-1" && c.body.includes("v0.4 wave"))).toBe(true);
  });

  it("interviews a card with an open decision in autonomous mode: reversible answers are provisional, an irreducible one waits as one question", async () => {
    const t = pullSetup((text) => {
      if (pulled(text) === "APP-1") return asks("APP-1", "db", "Which database for APP-1?");
      if (pulled(text) === "APP-2")
        return asks("APP-2", "key", "Provide the production API key for APP-2 now?");
      if (text.includes("Which database for APP-1?: SQLite")) return promote("APP-1");
      return undefined;
    });
    await t.add("APP-1");
    await t.add("APP-2");
    await t.round();
    expect(t.status("APP-1")).not.toBe("backlog");
    const decisions = t.heart.decisions.list("app");
    expect(decisions.map((d) => d.choice)).toEqual(["SQLite"]);
    expect(await t.notes()).toContain("APP-1 Card APP-1: interviewed and promoted");
    // The irreducible question waits for the user, as one question with its options and the recommendation.
    expect(t.status("APP-2")).toBe("backlog");
    const chat = t.heart.sessions.chats.forCard("app", "APP-2");
    expect(chat).toBeDefined();
    expect(
      chatSays(t.heart, chat?.sessionId ?? "", "Provide the production API key for APP-2 now? (It asks for"),
    ).toBe(true);
    expect(chatSays(t.heart, chat?.sessionId ?? "", "options: SQLite / Postgres; recommended: SQLite")).toBe(
      true,
    );
  });

  it("never blocks other cards while one waits for an answer, lists it in the digest and promotes it once answered", async () => {
    const t = pullSetup((text) => {
      if (pulled(text) === "APP-1")
        return asks("APP-1", "key", "Provide the production API key for APP-1 now?");
      if (pulled(text) === "APP-2") return promote("APP-2");
      if (pulled(text) === "APP-3") return promote("APP-3");
      if (text.includes("The key is in the vault")) return promote("APP-1");
      return undefined;
    });
    t.settings.update({ interview: { maxParallel: { autonomous: 1 } } });
    await t.add("APP-1", { createdAt: "2026-12-01T00:00:00Z" });
    await t.add("APP-2", { createdAt: "2026-12-02T00:00:00Z" });
    // The next milestone: it follows once v0.4 has no card left to pull but the waiting one.
    await t.add("APP-3", { version: "v0.5" });
    for (let i = 0; i < 3 && t.status("APP-3") === "backlog"; i++) await t.round();
    expect([t.status("APP-1"), t.status("APP-2"), t.status("APP-3")]).toEqual(["backlog", "ready", "ready"]);
    const digest = await t.heart.digestOf("app");
    expect(digest.items.some((i) => i.card === "APP-1" && i.detail.includes("waits for your answer"))).toBe(
      true,
    );

    const chat = t.heart.sessions.chats.forCard("app", "APP-1");
    await t.heart.chat(chat?.sessionId ?? "", "The key is in the vault: use it.");
    expect(t.status("APP-1")).not.toBe("backlog");
    await t.round();
    expect(await t.notes()).toContain("APP-1 Card APP-1: interviewed and promoted");
  });

  it("retries a failed planning within a bound, then lists the card with its reason", async () => {
    const t = pullSetup((text) =>
      pulled(text) ? "I cannot plan this card: the API is unknown." : undefined,
    );
    await t.add("APP-1");
    for (let i = 0; i < PULL_ATTEMPTS + 2; i++) {
      await t.round();
      t.advance(PULL_RETRY_MS * PULL_ATTEMPTS);
    }
    expect(t.briefs).toEqual(Array.from({ length: PULL_ATTEMPTS }, () => "APP-1"));
    expect(t.status("APP-1")).toBe("backlog");
    const digest = await t.heart.digestOf("app");
    expect(
      digest.items.some(
        (i) =>
          i.card === "APP-1" &&
          i.detail.includes("could not plan") &&
          i.detail.includes("the API is unknown"),
      ),
    ).toBe(true);
  });

  it("opens no planning session while the session window is at the stop, and opens it after the reset", async () => {
    const t = pullSetup((text) => (pulled(text) === "APP-1" ? promote("APP-1") : undefined));
    const reading = (utilization: number | null) =>
      t.heart.usage.onRateLimit("fake", {
        type: "rate_limit",
        window: "session",
        windowMinutes: 300,
        utilization,
        resetsAt: new Date(Date.parse("2026-12-20T13:00:00Z")).toISOString(),
        rejected: false,
        source: "test",
      });
    await t.add("APP-1");
    reading(0.95);
    expect(t.heart.pullHeld()).toContain("95%");
    await t.round();
    expect(t.briefs).toEqual([]);
    expect(t.status("APP-1")).toBe("backlog");

    reading(null);
    expect(t.heart.pullHeld()).toBeNull();
    await t.round();
    expect(t.briefs).toEqual(["APP-1"]);
    expect(t.status("APP-1")).not.toBe("backlog");
  });

  it("shows in the digest the near-term cards promoted, planned, interviewed, waiting and closed as already done", async () => {
    let commit = "";
    const t = pullSetup((text) => {
      if (pulled(text) === "APP-2") return promote("APP-2");
      if (pulled(text) === "APP-3") return asks("APP-3", "db", "Which database for APP-3?");
      if (text.includes("Which database for APP-3?: SQLite")) return promote("APP-3");
      if (pulled(text) === "APP-4")
        return asks("APP-4", "key", "Provide the production API key for APP-4 now?");
      if (pulled(text) === "APP-5")
        return block({ action: "close_card", card: "APP-5", commit, reason: "main has it" });
      return undefined;
    });
    commit = git(t.code, "rev-parse", "main").trim();
    await t.add("APP-1", { writeScope: ["src/APP-1/**"], acceptance: ["one"] });
    for (const id of ["APP-2", "APP-3", "APP-4", "APP-5"]) await t.add(id);
    await t.round();
    const digest = await t.heart.digestOf("app");
    const has = (card: string, text: string) =>
      digest.items.some(
        (i) => (i.card === card || i.title.startsWith(`${card} `)) && `${i.title} ${i.detail}`.includes(text),
      );
    expect(t.heart.undoLog.list("app").some((e) => e.card === "APP-1" && e.action === "promote_card")).toBe(
      true,
    );
    expect(digest.items.some((i) => i.card === "APP-1")).toBe(true);
    expect(has("APP-2", "planned and promoted")).toBe(true);
    expect(has("APP-3", "interviewed and promoted")).toBe(true);
    expect(has("APP-4", "waits for your answer")).toBe(true);
    expect(has("APP-5", "closed as already done")).toBe(true);
  });
});

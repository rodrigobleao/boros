import { join } from "node:path";
import { Card, QueueEntry, withCardPriority } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { newCard, setup, stopHeart } from "../../test/heart-setup";
import { createApp } from "../server/app";

afterEach(stopHeart);

/** A heart whose project `app` holds these Ready cards (and any other status given). */
async function seeded(cards: Array<Partial<Card> & { id: string }>) {
  const t = setup({});
  const project = t.heart.projects.get("app");
  for (const [i, c] of cards.entries())
    await t.backend.createCard(
      project,
      // priorityCritical defaults to false, which would read as "not critical": set both as new code does.
      withCardPriority(
        Card.parse({
          ...newCard(c.id),
          writeScope: [`src/${c.id}/**`],
          project: "app",
          status: "ready",
          createdAt: `2026-12-0${i + 1}T00:00:00Z`,
          ...c,
        }),
        c.priority ?? "normal",
      ),
    );
  return t;
}

describe("the card queue", () => {
  it("GET /api/projects/:slug/queue returns ready, unblocked cards in selection order", async () => {
    const t = await seeded([
      { id: "APP-1" },
      { id: "APP-2", status: "backlog", backlog: "near-term", dependsOn: ["APP-1"] },
      { id: "APP-3", priority: "critical", rank: 2 },
      { id: "APP-4", priority: "low", dependsOn: ["APP-2"] },
      { id: "APP-5", priority: "high" },
      { id: "APP-6", status: "done" },
    ]);
    const { app } = createApp({
      heart: t.heart,
      settings: t.settings,
      passkeys: {} as never,
      uiDist: join(t.root, "no-ui"),
      settingsRepo: t.paths.settingsRepo,
      authDisabled: true,
    });
    const r = await app.request("/api/projects/app/queue");
    expect(r.status).toBe(200);
    const body = QueueEntry.array().parse(await r.json());
    expect(body).toEqual([
      { card: "APP-3", position: 1, priority: "critical", rank: 2, reason: "critical · rank 2" },
      { card: "APP-5", position: 2, priority: "high", rank: null, reason: "high" },
      { card: "APP-1", position: 3, priority: "normal", rank: null, reason: "normal · unblocks 2 cards" },
    ]);
  });

  it("rattle lists the next five cards of the queue with position, id, title and reason", async () => {
    const t = await seeded(
      Array.from({ length: 6 }, (_, i) => ({ id: `APP-${i + 1}`, priority: "high" as const, rank: 6 - i })),
    );
    const rattle = await t.heart.command("app", "rattle");
    expect(rattle).toContain(
      [
        "- next in the queue (1 more):",
        "  1. APP-6 Card APP-6 (high · rank 1)",
        "  2. APP-5 Card APP-5 (high · rank 2)",
        "  3. APP-4 Card APP-4 (high · rank 3)",
        "  4. APP-3 Card APP-3 (high · rank 4)",
        "  5. APP-2 Card APP-2 (high · rank 5)",
      ].join("\n"),
    );
    expect(rattle).not.toContain("APP-1 Card APP-1");
  });
});

const block = (action: unknown) => `\`\`\`boros-action\n${JSON.stringify(action)}\n\`\`\``;

/** A project with these cards and a head that answers "go" with `action`. */
async function headWith(cards: Array<Partial<Card> & { id: string }>, action: unknown) {
  const t = setup({ respond: (_opts, text) => (text.endsWith("go") ? block(action) : "ok") });
  const project = t.heart.projects.get("app");
  for (const [i, c] of cards.entries())
    await t.backend.createCard(
      project,
      withCardPriority(
        Card.parse({
          ...newCard(c.id),
          writeScope: [`src/${c.id}/**`],
          project: "app",
          status: "ready",
          createdAt: `2026-12-0${i + 1}T00:00:00Z`,
          ...c,
        }),
        c.priority ?? "normal",
      ),
    );
  await t.heart.cards(project);
  const head = t.heart.head("app");
  const said = () =>
    t.heart.sessions
      .messages(head.id)
      .filter((m) => m.role === "system")
      .map((m) => m.text);
  const card = (id: string) => t.backend.cards.get(`app/${id}`);
  const priorities = () =>
    cards.map((c) => [c.id, card(c.id)?.priority, card(c.id)?.rank ?? null, card(c.id)?.priorityCritical]);
  return { ...t, project, say: () => t.heart.chat(head.id, "go"), said, card, priorities };
}

const reorder = {
  action: "set_priority",
  reason: "the release needs APP-3 first",
  cards: [
    { card: "APP-1", priority: "high", rank: 2 },
    { card: "APP-2", priority: "low" },
    { card: "APP-3", priority: "critical", rank: 1 },
  ],
};

describe("set_priority (HEART-136)", () => {
  it("changes every card's priority and rank, rewrites each issue and records one undo entry", async () => {
    const t = await headWith(
      [{ id: "APP-1" }, { id: "APP-2", status: "backlog", backlog: "near-term", rank: 4 }, { id: "APP-3" }],
      reorder,
    );
    const updated: string[] = [];
    const update = t.backend.updateCard.bind(t.backend);
    t.backend.updateCard = (...args: Parameters<typeof update>) => {
      updated.push(args[1].id);
      return update(...args);
    };
    await t.say();
    expect(t.priorities()).toEqual([
      ["APP-1", "high", 2, false],
      ["APP-2", "low", 4, false],
      ["APP-3", "critical", 1, true],
    ]);
    expect(updated.sort()).toEqual(["APP-1", "APP-2", "APP-3"]);
    expect(t.card("APP-2")?.status).toBe("backlog");
    const entries = t.heart.undoLog.list("app");
    expect(entries.map((e) => [e.card, e.action])).toEqual([["APP-1, APP-2, APP-3", "set_priority"]]);
    expect(t.said().some((m) => m.startsWith("Set the priority of APP-1 high · rank 2"))).toBe(true);
  });

  it("shows the new order in boros status", async () => {
    const t = await headWith([{ id: "APP-1" }, { id: "APP-2" }, { id: "APP-3" }], reorder);
    await t.say();
    const rattle = await t.heart.command("app", "rattle");
    expect(rattle).toContain(
      [
        "  1. APP-3 Card APP-3 (critical · rank 1)",
        "  2. APP-1 Card APP-1 (high · rank 2)",
        "  3. APP-2 Card APP-2 (low)",
      ].join("\n"),
    );
  });

  it("changes the cards it can and lists the unknown, done, cancelled and running ones as skipped", async () => {
    const action = {
      action: "set_priority",
      reason: "reorder",
      cards: [
        { card: "APP-1", priority: "high", rank: 1 },
        { card: "APP-2", priority: "high" },
        { card: "APP-3", priority: "high" },
        { card: "APP-4", priority: "high" },
        { card: "APP-9", priority: "high" },
      ],
    };
    const t = await headWith(
      [
        { id: "APP-1" },
        { id: "APP-2", status: "done" },
        { id: "APP-3", status: "cancelled" },
        { id: "APP-4", status: "in_progress" },
      ],
      action,
    );
    await t.say();
    expect(t.card("APP-1")?.priority).toBe("high");
    expect(t.card("APP-1")?.rank).toBe(1);
    expect(t.card("APP-2")?.priority).not.toBe("high");
    const note = t.said().find((m) => m.includes("Skipped"));
    expect(note).toContain("Set the priority of APP-1");
    expect(note).toContain("unknown: APP-9");
    expect(note).toContain("done: APP-2");
    expect(note).toContain("cancelled: APP-3");
    expect(note).toContain("APP-4 (in_progress)");
  });

  it("changes nothing when every card it names is unknown or finished", async () => {
    const action = {
      action: "set_priority",
      reason: "reorder",
      cards: [
        { card: "APP-2", priority: "high" },
        { card: "APP-9", priority: "high" },
      ],
    };
    const t = await headWith([{ id: "APP-1" }, { id: "APP-2", status: "done" }], action);
    const before = t.priorities();
    await t.say();
    expect(t.priorities()).toEqual(before);
    expect(t.heart.undoLog.list("app")).toEqual([]);
    const failure = t.said().find((m) => m.includes("set_priority changed nothing"));
    expect(failure).toContain("unknown: APP-9");
    expect(failure).toContain("done: APP-2");
  });

  /**
   * Starts APP-1 (status in_progress, in the backend and the cache) while APP-3's issue is written, after APP-1's own
   * write; then fails APP-3's write if asked.
   */
  function startDuringWrites(t: Awaited<ReturnType<typeof headWith>>, fail = false): void {
    const update = t.backend.updateCard.bind(t.backend);
    t.backend.updateCard = async (...args: Parameters<typeof update>) => {
      const [project, card] = args;
      if (card.id === "APP-3" && t.card("APP-1")?.status === "ready") {
        const started = Card.parse({ ...t.heart.cachedCard("app", "APP-1"), status: "in_progress" });
        await t.backend.setStatus(project, started, "in_progress");
        t.heart.cacheCard("app", started);
        if (fail) throw new Error("GitHub is down");
      }
      return update(...args);
    };
  }

  it("keeps the status of a listed card the scheduler starts while the issues are written", async () => {
    const t = await headWith([{ id: "APP-1" }, { id: "APP-2" }, { id: "APP-3" }], reorder);
    startDuringWrites(t);
    await t.say();
    expect(t.card("APP-1")?.status).toBe("in_progress");
    expect(t.heart.cachedCard("app", "APP-1")?.status).toBe("in_progress");
    expect(t.card("APP-1")?.priority).toBe("high");
  });

  it("puts back the previous priorities without the old status when a write fails", async () => {
    const t = await headWith([{ id: "APP-1" }, { id: "APP-2" }, { id: "APP-3" }], reorder);
    const before = t.priorities();
    startDuringWrites(t, true);
    await t.say();
    expect(t.priorities()).toEqual(before);
    expect(t.card("APP-1")?.status).toBe("in_progress");
    expect(t.heart.cachedCard("app", "APP-1")?.status).toBe("in_progress");
    expect(t.heart.undoLog.list("app")).toEqual([]);
    expect(t.said().some((m) => m.includes("set_priority changed nothing: writing APP-3 failed"))).toBe(true);
  });

  it("undo restores every card's previous priority and rank in one step", async () => {
    const t = await headWith(
      [
        { id: "APP-1", priority: "low", rank: 3 },
        { id: "APP-2", status: "backlog", backlog: "near-term" },
        { id: "APP-3", priority: "high", rank: 1 },
      ],
      reorder,
    );
    const before = t.priorities();
    await t.say();
    expect(t.priorities()).not.toEqual(before);
    const [entry] = t.heart.undoLog.list("app");
    if (!entry) throw new Error("no undo entry");
    const undone = await t.heart.undo(entry.id);
    expect(t.priorities()).toEqual(before);
    expect(undone.undoNote).toContain(
      "Previous priorities restored: APP-1 low · rank 3, APP-2 normal, APP-3 high · rank 1",
    );
    const cached = await t.heart.cards(t.project);
    expect(cached.find((c) => c.id === "APP-3")?.priority).toBe("high");
  });
});

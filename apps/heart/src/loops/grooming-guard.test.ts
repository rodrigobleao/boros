import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { newCard, setup, stopHeart } from "../../test/heart-setup";
import { HeadAction } from "../sessions/protocol";
import {
  groomingCreated,
  groomingDay,
  groomingRefusal,
  groomingUsed,
  markGroomingSession,
  narrows,
} from "./grooming-guard";

afterEach(stopHeart);

const files = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, i) => `src/mod/f${String(i + from).padStart(2, "0")}.ts`);

const PIECES = [
  { title: "First half", acceptance: ["the first half works"], writeScope: files(0, 2) },
  { title: "Second half", acceptance: ["the second half works"], writeScope: files(2, 4) },
];

/** A heart whose project `app` holds cards APP-1.. with the statuses given, and a grooming session to act from. */
function groomingSetup(statuses: Card["status"][], now?: () => Date) {
  let replans = 0;
  const answer = { pieces: PIECES };
  const env = setup(
    {
      respond: (opts) => {
        if (opts.instructions.includes("You are the boros replanner")) {
          replans++;
          return `\`\`\`boros-replan\n${JSON.stringify({ pieces: answer.pieces })}\n\`\`\``;
        }
        return "ok";
      },
    },
    undefined,
    now ? { now } : {},
  );
  statuses.forEach((status, i) => {
    const id = `APP-${i + 1}`;
    env.backend.cards.set(
      `app/${id}`,
      Card.parse({
        ...newCard(id, { title: `Grooming card ${i + 1}`, writeScope: [`src/m${i + 1}/**`] }),
        project: "app",
        createdAt: "2026-12-01T00:00:00.000Z",
        status,
      }),
    );
  });
  const session = env.heart.head("app").id;
  markGroomingSession(env.db, session, "app");
  const status = (id: string) => env.backend.cards.get(`app/${id}`)?.status;
  const notes = () =>
    env.db.all<{ title: string; detail: string }>(
      "SELECT title, detail FROM digest_items WHERE project = 'app' AND kind = 'note' AND ref LIKE 'grooming-refused:%'",
    );
  const undo = () =>
    env.db.all<{ card_id: string; action: string }>("SELECT card_id, action FROM undo_log ORDER BY seq");
  /** The action as the head's parser reads it, run as the head's batch runs it. */
  const groom = (action: unknown) => env.heart.execute("app", HeadAction.parse(action), session);
  /** The action called as a head's tool: resolves to what the session is told. */
  const tool = (action: unknown) => env.heart.toolAction("app", session, HeadAction.parse(action));
  const created = () =>
    [...env.backend.cards.values()].filter((c) => c.title.startsWith("New grooming card"));
  /** A card too large: two criteria over four files, which the fake replanner splits in two halves. */
  const large = (id: string, extra: Partial<Card> = {}) =>
    env.backend.cards.set(`app/${id}`, {
      ...(env.backend.cards.get(`app/${id}`) as Card),
      acceptance: ["the first half works", "the second half works"],
      writeScope: files(0, 4),
      ...extra,
    });
  const today = () => groomingCreated(env.db, "app", groomingDay(env.heart.now()));
  return {
    ...env,
    session,
    status,
    notes,
    undo,
    groom,
    tool,
    created,
    large,
    today,
    answer,
    replans: () => replans,
  };
}

const NARROW = {
  action: "update_card",
  card: "APP-1",
  changes: { acceptance: ["the first half works"], writeScope: files(0, 2) },
  reason: "too large",
};

const fresh = (id: string, extra: Partial<Card> = {}) =>
  newCard(id, { title: `New grooming card ${id}`, writeScope: [`lib/${id.toLowerCase()}/**`], ...extra });

describe("grooming guard (ADR 0104)", () => {
  it("lets grooming update a Ready card and cancel a backlog card", async () => {
    const t = groomingSetup(["ready", "backlog", "ready"]);
    await t.groom({ action: "update_card", card: "APP-1", changes: { title: "Renamed" }, reason: "tidy" });
    await t.groom({ action: "cancel_card", card: "APP-2", reason: "duplicate of APP-3" });
    expect(t.backend.cards.get("app/APP-1")?.title).toBe("Renamed");
    expect(t.status("APP-2")).toBe("cancelled");
    expect(t.notes()).toEqual([]);
  });

  it("refuses an action on a running card with the reason and records it", async () => {
    const t = groomingSetup(["in_progress", "ready"]);
    await expect(
      t.groom({ action: "update_card", card: "APP-1", changes: { title: "x" }, reason: "tidy" }),
    ).rejects.toThrow("APP-1 is in_progress: grooming acts only on Ready and backlog cards");
    expect(t.backend.cards.get("app/APP-1")?.title).toBe("Grooming card 1");
    expect(t.notes()).toEqual([
      {
        title: "Grooming: update_card on APP-1 refused",
        detail: "APP-1 is in_progress: grooming acts only on Ready and backlog cards",
      },
    ]);
  });

  it("refuses an action on a card whose run is starting while it still reads Ready", async () => {
    const t = groomingSetup(["ready", "ready"]);
    t.heart.running.set("app/APP-1", new Promise(() => {}));
    await expect(
      t.groom({ action: "cancel_card", card: "APP-1", reason: "duplicate of APP-2" }),
    ).rejects.toThrow("APP-1 is running");
    expect(t.status("APP-1")).toBe("ready");
    t.heart.running.delete("app/APP-1");
  });

  it("holds the card it changes so no run starts on it meanwhile", async () => {
    const t = groomingSetup(["ready"]);
    const held: boolean[] = [];
    const update = t.backend.updateCard.bind(t.backend);
    t.backend.updateCard = async (...args: Parameters<typeof update>) => {
      held.push(t.heart.editing.has("app/APP-1"));
      return update(...args);
    };
    await t.groom({ action: "update_card", card: "APP-1", changes: { title: "Renamed" }, reason: "tidy" });
    expect(held).toEqual([true]);
    expect(t.heart.editing.has("app/APP-1")).toBe(false);
  });

  it("refuses an action on an in-review card", async () => {
    const t = groomingSetup(["review", "ready"]);
    await expect(
      t.groom({ action: "cancel_card", card: "APP-1", reason: "duplicate of APP-2" }),
    ).rejects.toThrow("APP-1 is review");
    expect(t.status("APP-1")).toBe("review");
    expect(t.notes()).toHaveLength(1);
  });

  it("refuses an action on a done card", async () => {
    const t = groomingSetup(["done"]);
    await expect(
      t.groom({ action: "update_card", card: "APP-1", changes: { title: "x" }, reason: "tidy" }),
    ).rejects.toThrow("APP-1 is done");
    expect(t.notes()).toHaveLength(1);
  });

  it("refuses a promote_card with the reason and records it", async () => {
    const t = groomingSetup(["backlog"]);
    const told = await t.tool({
      action: "promote_card",
      card: "APP-1",
      fields: { writeScope: ["src/m1/**"], acceptance: ["it works"], tokenBudget: 300000, risk: "low" },
      reason: "next",
    });
    expect(told).toContain("not promote_card");
    expect(t.status("APP-1")).toBe("backlog");
    // The session hears the refusal as its action's failure.
    expect(t.heart.headNotes.get(t.session)?.join("\n")).toContain("promote_card refused");
    expect(t.notes()).toEqual([
      {
        title: "Grooming: promote_card on APP-1 refused",
        detail: "grooming may only send create_cards, update_card and cancel_card, not promote_card",
      },
    ]);
  });

  it("refuses a command before it runs", async () => {
    const t = groomingSetup(["ready"]);
    let bites = 0;
    const command = t.heart.command.bind(t.heart);
    t.heart.command = async (...args: Parameters<typeof command>) => {
      bites++;
      return command(...args);
    };
    const told = await t.tool({ action: "run_command", command: "bite" });
    expect(told).toContain("not run_command");
    expect(bites).toBe(0);
    expect(t.notes().map((n) => n.title)).toEqual(["Grooming: run_command refused"]);
  });

  it("refuses an action that would wait for the user instead of queueing it", async () => {
    const t = groomingSetup(["ready"]);
    const told = await t.tool({ action: "run_command", command: "bite", offer: true });
    expect(told).toContain("not run_command");
    expect(t.heart.listPendingActions()).toEqual([]);
    expect(t.notes()).toHaveLength(1);
  });

  it("refuses priority changes through update_card", async () => {
    const t = groomingSetup(["ready"]);
    await expect(
      t.groom({ action: "update_card", card: "APP-1", changes: { priority: "critical" }, reason: "urgent" }),
    ).rejects.toThrow("grooming never changes priorities (priority)");
    expect(t.backend.cards.get("app/APP-1")?.priority).not.toBe("critical");
  });

  it("refuses to move a long-term backlog card to the near-term lane, and lets a near-term card be parked long-term", async () => {
    const t = groomingSetup(["backlog", "backlog"]);
    const lane = (id: string, backlog: Card["backlog"]) => {
      const card = t.backend.cards.get(`app/${id}`) as Card;
      t.backend.cards.set(`app/${id}`, { ...card, backlog });
    };
    lane("APP-1", "long-term");
    lane("APP-2", "near-term");
    await expect(
      t.groom({ action: "update_card", card: "APP-1", changes: { lane: "near-term" }, reason: "due soon" }),
    ).rejects.toThrow("APP-1 is in the long-term backlog: only the user moves it to near-term");
    expect(t.backend.cards.get("app/APP-1")?.backlog).toBe("long-term");
    expect(t.notes()).toHaveLength(1);

    await t.groom({
      action: "update_card",
      card: "APP-2",
      changes: { lane: "long-term" },
      reason: "some day",
    });
    expect(t.backend.cards.get("app/APP-2")?.backlog).toBe("long-term");
    // Nothing the tick does afterwards releases either.
    t.heart.economy.setEat("app", "eating", null);
    await t.heart.tick();
    expect([t.status("APP-1"), t.status("APP-2")]).toEqual(["backlog", "backlog"]);
  });

  it("guards nothing for a session that is not grooming", async () => {
    const t = groomingSetup(["in_progress"]);
    await t.heart.execute(
      "app",
      HeadAction.parse({
        action: "update_card",
        card: "APP-1",
        changes: { title: "Renamed" },
        reason: "tidy",
      }),
    );
    expect(t.backend.cards.get("app/APP-1")?.title).toBe("Renamed");
  });

  it("cancels one of two duplicates with reason 'duplicate of <ID>' and keeps the other", async () => {
    const t = groomingSetup(["ready", "backlog"]);
    await t.groom({ action: "cancel_card", card: "APP-2", reason: "duplicate of APP-1" });
    await expect(
      t.groom({ action: "cancel_card", card: "APP-1", reason: "duplicate of APP-2" }),
    ).rejects.toThrow("APP-2 is cancelled");
    expect([t.status("APP-1"), t.status("APP-2")]).toEqual(["ready", "cancelled"]);
  });

  it("keeps one of two duplicates when both are cancelled at once", async () => {
    const t = groomingSetup(["ready", "ready"]);
    await Promise.allSettled([
      t.groom({ action: "cancel_card", card: "APP-1", reason: "duplicate of APP-2" }),
      t.groom({ action: "cancel_card", card: "APP-2", reason: "duplicate of APP-1" }),
    ]);
    expect([t.status("APP-1"), t.status("APP-2")]).not.toEqual(["cancelled", "cancelled"]);
  });

  it("refuses a duplicate of a done card", async () => {
    const t = groomingSetup(["ready", "done"]);
    await expect(
      t.groom({ action: "cancel_card", card: "APP-1", reason: "duplicate of APP-2" }),
    ).rejects.toThrow("APP-2 is done");
    expect(t.status("APP-1")).toBe("ready");
  });

  it("refuses a cancel whose reason names no duplicate", async () => {
    const t = groomingSetup(["ready"]);
    await expect(t.groom({ action: "cancel_card", card: "APP-1", reason: "too large" })).rejects.toThrow(
      'grooming cancels only duplicates, with the reason "duplicate of <ID>"',
    );
    expect(t.status("APP-1")).toBe("ready");
  });

  it("never logs or records a duplicate reference that is no card reference", async () => {
    const t = groomingSetup(["ready"]);
    const secret = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
    await expect(
      t.groom({ action: "cancel_card", card: "APP-1", reason: `duplicate of ${secret}` }),
    ).rejects.toThrow("grooming cancels only duplicates");
    expect(t.logged.join("\n")).not.toContain(secret);
    expect(JSON.stringify(t.notes())).not.toContain(secret);
  });

  it("narrows a card too large in place and creates its remainder depending on it", async () => {
    const t = groomingSetup(["ready"]);
    t.large("APP-1");
    await t.groom(NARROW);
    expect(t.replans()).toBe(1);
    const narrowed = t.backend.cards.get("app/APP-1");
    const remainder = [...t.backend.cards.values()].find((c) => c.title === "Second half");
    // The card itself is narrowed: it keeps its id and status, and holds only the first half's work.
    expect(narrowed?.status).toBe("ready");
    expect(narrowed?.acceptance).toEqual(["the first half works"]);
    expect(narrowed?.writeScope).toEqual(files(0, 2));
    // The work it lost is the remainder's, a new card that waits for it.
    expect(remainder?.acceptance).toEqual(["the second half works"]);
    expect(remainder?.writeScope).toEqual(files(2, 4));
    expect(remainder?.dependsOn).toEqual(["APP-1"]);
    expect(t.today()).toEqual([remainder?.id]);
    expect(t.undo()).toEqual([
      { card_id: "APP-1", action: "update_card" },
      { card_id: remainder?.id, action: "create_cards" },
    ]);
    expect(t.heart.editing.size).toBe(0);
  });

  it("treats an update that replaces a criterion or a scope entry by a narrower one as a split", async () => {
    const t = groomingSetup(["ready"]);
    t.large("APP-1", { acceptance: ["both halves work"], writeScope: ["src/mod/**"] });
    // As many criteria and entries as before, each narrower.
    await t.groom({
      action: "update_card",
      card: "APP-1",
      changes: { acceptance: ["the first half works"], writeScope: ["src/mod/f00.ts"] },
      reason: "too large",
    });
    expect(t.replans()).toBe(1);
    expect([...t.backend.cards.values()].some((c) => c.dependsOn.includes("APP-1"))).toBe(true);
  });

  it("lets grooming add a criterion and a scope entry without a split", async () => {
    const t = groomingSetup(["ready"]);
    const acceptance = [...(t.backend.cards.get("app/APP-1")?.acceptance ?? []), "and is documented"];
    await t.groom({
      action: "update_card",
      card: "APP-1",
      changes: { acceptance, writeScope: ["src/m1/**", "docs/m1.md"] },
      reason: "missing criterion",
    });
    expect(t.replans()).toBe(0);
    expect(t.backend.cards.get("app/APP-1")?.acceptance).toEqual(acceptance);
    expect(t.backend.cards.get("app/APP-1")?.writeScope).toContain("docs/m1.md");
  });

  it("splits a backlog card that has a write scope into backlog cards, promoting none", async () => {
    const t = groomingSetup(["backlog"]);
    t.large("APP-1", { backlog: "near-term" });
    await t.groom({ ...NARROW, changes: { acceptance: ["the first half works"] } });
    const remainder = [...t.backend.cards.values()].find((c) => c.title === "Second half");
    expect(t.backend.cards.get("app/APP-1")).toMatchObject({
      status: "backlog",
      acceptance: ["the first half works"],
      writeScope: files(0, 2),
    });
    expect(remainder).toMatchObject({ status: "backlog", backlog: "near-term", dependsOn: ["APP-1"] });
  });

  it("refuses to narrow a backlog card that has no write scope yet", async () => {
    const t = groomingSetup(["backlog"]);
    t.large("APP-1", { writeScope: [] });
    await expect(t.groom({ ...NARROW, changes: { acceptance: ["the first half works"] } })).rejects.toThrow(
      "APP-1 has no write scope yet: the replan splits a card by its write scope",
    );
    expect(t.replans()).toBe(0);
    expect(t.backend.cards.get("app/APP-1")?.acceptance).toHaveLength(2);
  });

  it("never lets a split create more cards than the daily cap leaves", async () => {
    const t = groomingSetup(["ready"]);
    t.settings.update({ loops: { dailyCardCap: 2 } });
    await t.groom({ action: "create_cards", cards: [fresh("APP-7")] });
    t.large("APP-1");
    // One card may still be created; the replanner answers with two remainders, twice.
    t.answer.pieces = [
      { title: "First", acceptance: ["the first half works"], writeScope: files(0, 2) },
      { title: "Second", acceptance: ["the second half works"], writeScope: files(2, 3) },
      { title: "Third", acceptance: ["the rest works"], writeScope: files(3, 4) },
    ];
    await expect(t.groom(NARROW)).rejects.toThrow("the split has 3 pieces, and at most 2 may be made now");
    expect(t.today()).toHaveLength(1);
    expect(t.backend.cards.size).toBe(2);
    expect(t.backend.cards.get("app/APP-1")?.writeScope).toEqual(files(0, 4));
    expect(groomingUsed(t.db, "app", groomingDay(t.heart.now()))).toBe(1);
  });

  it("refuses a split once the daily cap is reached", async () => {
    const t = groomingSetup(["ready"]);
    t.settings.update({ loops: { dailyCardCap: 1 } });
    await t.groom({ action: "create_cards", cards: [fresh("APP-7")] });
    t.large("APP-1");
    await expect(t.groom(NARROW)).rejects.toThrow("is reached");
    expect(t.replans()).toBe(0);
  });

  it("refuses a split whose remainder would be created on a day whose cap is used", async () => {
    let at = new Date(2026, 11, 19, 23, 59);
    const t = groomingSetup(["ready"], () => at);
    t.settings.update({ loops: { dailyCardCap: 1 } });
    t.large("APP-1");
    // The replan answers after midnight, when another creation has used the new day's cap.
    t.db.kvSet("grooming.created:app:2026-12-20", JSON.stringify({ created: ["APP-50"] }));
    const send = t.heart.sessions.send.bind(t.heart.sessions);
    t.heart.sessions.send = async (...args: Parameters<typeof send>) => {
      at = new Date(2026, 11, 20, 0, 1);
      return send(...args);
    };
    await expect(t.groom(NARROW)).rejects.toThrow(
      "grooming created or is creating 1 card(s) in app on 2026-12-20",
    );
    expect(t.backend.cards.size).toBe(1);
    expect(t.backend.cards.get("app/APP-1")?.writeScope).toEqual(files(0, 4));
  });

  it("counts and audits a remainder created before the card could not be narrowed", async () => {
    const t = groomingSetup(["ready"]);
    t.large("APP-1");
    const update = t.backend.updateCard.bind(t.backend);
    t.backend.updateCard = async () => {
      throw new Error("GitHub is down");
    };
    await expect(t.groom(NARROW)).rejects.toThrow("it could not be narrowed");
    t.backend.updateCard = update;
    const remainder = [...t.backend.cards.values()].find((c) => c.title === "Second half");
    expect(remainder).toBeDefined();
    expect(t.today()).toEqual([remainder?.id]);
    expect(t.undo()).toEqual([{ card_id: remainder?.id, action: "create_cards" }]);
    expect(groomingUsed(t.db, "app", groomingDay(t.heart.now()))).toBe(1);
  });

  it("leaves the dependencies of an in-review card alone when it splits the card it depends on", async () => {
    const t = groomingSetup(["ready", "review", "ready"]);
    t.large("APP-1");
    for (const id of ["APP-2", "APP-3"])
      t.backend.cards.set(`app/${id}`, {
        ...(t.backend.cards.get(`app/${id}`) as Card),
        dependsOn: ["APP-1"],
      });
    await t.groom(NARROW);
    const remainder = [...t.backend.cards.values()].find((c) => c.title === "Second half");
    expect(t.backend.cards.get("app/APP-2")?.dependsOn).toEqual(["APP-1"]);
    expect(t.backend.cards.get("app/APP-3")?.dependsOn).toEqual([remainder?.id]);
    expect(t.undo().map((u) => u.card_id)).not.toContain("APP-2");
    expect(t.heart.headNotes.get(t.session)?.join("\n")).toContain("APP-2 still depend(s) on APP-1");
  });

  it("changes a card's model pin while it holds the card", async () => {
    const t = groomingSetup(["ready"]);
    t.backend.cards.set("app/APP-1", {
      ...(t.backend.cards.get("app/APP-1") as Card),
      modelOverride: { runtime: "fake", model: "fake-1" },
    });
    await t.groom({
      action: "update_card",
      card: "APP-1",
      changes: { modelOverride: null },
      reason: "stale",
    });
    expect(t.backend.cards.get("app/APP-1")?.modelOverride).toBeUndefined();
    expect(t.heart.editing.size).toBe(0);
    expect(t.notes()).toEqual([]);
  });

  it("never cancels and recreates a card too large", async () => {
    const t = groomingSetup(["ready"]);
    await t.groom({ action: "create_cards", cards: [fresh("APP-9")] });
    const created = groomingCreated(t.db, "app", groomingDay(t.heart.now()));
    expect(created).toHaveLength(1);
    await expect(
      t.groom({ action: "cancel_card", card: "APP-1", reason: `duplicate of ${created[0]}` }),
    ).rejects.toThrow("a card is never cancelled and recreated");
    expect(t.status("APP-1")).toBe("ready");
  });

  it("audits a backlog card grooming creates", async () => {
    const t = groomingSetup([]);
    await t.groom({
      action: "create_cards",
      cards: [
        {
          id: "APP-9",
          title: "New grooming card APP-9",
          repo: "web",
          type: "feat",
          description: "later",
          backlog: "near-term",
        },
      ],
    });
    const [card] = t.created();
    expect(card?.status).toBe("backlog");
    expect(t.undo()).toEqual([{ card_id: card?.id, action: "create_cards" }]);
  });

  it("refuses card creations past the daily card cap with that reason", async () => {
    const t = groomingSetup([]);
    t.settings.update({ loops: { dailyCardCap: 2 } });
    await t.groom({ action: "create_cards", cards: [fresh("APP-7"), fresh("APP-8")] });
    await expect(t.groom({ action: "create_cards", cards: [fresh("APP-9")] })).rejects.toThrow(
      "the daily card cap (loops.dailyCardCap = 2) is reached",
    );
    expect(t.created()).toHaveLength(2);
    expect(t.notes().map((n) => n.title)).toEqual(["Grooming: create_cards refused"]);
  });

  it("holds the place of its creations before any card is created", async () => {
    const t = groomingSetup([]);
    const seen: number[] = [];
    const create = t.backend.createCard.bind(t.backend);
    t.backend.createCard = async (...args: Parameters<typeof create>) => {
      seen.push(groomingUsed(t.db, "app", groomingDay(t.heart.now())));
      return create(...args);
    };
    await t.groom({ action: "create_cards", cards: [fresh("APP-7"), fresh("APP-8")] });
    // Two places held from the start; each card created takes one of them, never one more.
    expect(seen).toEqual([2, 2]);
    expect(groomingUsed(t.db, "app", groomingDay(t.heart.now()))).toBe(2);
    expect(t.db.kvGet("grooming.pending:app")).toBe("{}");
  });

  it("counts and audits a card created by an action boros stopped in, and frees the place it held", async () => {
    const t = groomingSetup([]);
    t.settings.update({ loops: { dailyCardCap: 2 } });
    const now = t.heart.now();
    // A create_cards of two cards made the first, then boros stopped: no count, no undo entry, the place still held.
    await t.backend.createCard(
      t.heart.projects.get("app"),
      Card.parse({ ...fresh("APP-7"), project: "app", status: "ready", createdAt: now.toISOString() }),
    );
    t.db.kvSet(
      "grooming.pending:app",
      JSON.stringify({
        stopped: {
          day: groomingDay(now),
          count: 2,
          at: now.toISOString(),
          cards: [
            { repo: "web", title: "New grooming card APP-7" },
            { repo: "web", title: "New grooming card APP-8" },
          ],
        },
      }),
    );
    // The cap is 2 and one card exists: one more may be created, not two.
    await expect(
      t.groom({ action: "create_cards", cards: [fresh("APP-8"), fresh("APP-9")] }),
    ).rejects.toThrow("the daily card cap (loops.dailyCardCap = 2) is reached");
    expect(t.today()).toEqual(["APP-7"]);
    expect(t.undo()).toEqual([{ card_id: "APP-7", action: "create_cards" }]);
    await t.groom({ action: "create_cards", cards: [fresh("APP-8")] });
    expect(t.today()).toHaveLength(2);
  });

  it("recovers a create_cards a restart interrupted without creating or counting its card twice", async () => {
    const t = groomingSetup([]);
    const now = t.heart.now();
    const action = HeadAction.parse({ action: "create_cards", cards: [fresh("APP-7")] });
    const batch = t.heart.openBatch("app", t.session, [{ action }], false, false);
    t.db.run("UPDATE head_actions SET state = 'running' WHERE batch = ?", batch);
    await t.backend.createCard(
      t.heart.projects.get("app"),
      Card.parse({ ...fresh("APP-7"), project: "app", status: "ready", createdAt: now.toISOString() }),
    );
    t.db.kvSet(
      "grooming.pending:app",
      JSON.stringify({
        stopped: {
          day: groomingDay(now),
          count: 1,
          at: now.toISOString(),
          cards: [{ repo: "web", title: "New grooming card APP-7" }],
        },
      }),
    );
    await t.heart.resumeBatch(batch);
    expect(t.created()).toHaveLength(1);
    expect(t.today()).toEqual(["APP-7"]);
    expect(t.undo()).toEqual([{ card_id: "APP-7", action: "create_cards" }]);
    expect(groomingUsed(t.db, "app", groomingDay(now))).toBe(1);
  });

  it("does not split a card a second time when a restart interrupted its saved split", async () => {
    const t = groomingSetup(["ready"]);
    t.large("APP-1");
    await t.groom(NARROW);
    const remainder = [...t.backend.cards.values()].find((c) => c.title === "Second half");
    // As a heart that stopped right after the split was saved left it: the action still running, its place held,
    // nothing counted.
    const now = t.heart.now();
    t.db.kvSet(`grooming.created:app:${groomingDay(now)}`, JSON.stringify({ created: [] }));
    t.db.kvSet(
      "grooming.pending:app",
      JSON.stringify({
        stopped: {
          day: groomingDay(now),
          count: 4,
          at: now.toISOString(),
          split: { card: "APP-1", before: null },
        },
      }),
    );
    // The replanner had not kept what grooming proposed, so the card still reads as narrowed by the update.
    const action = HeadAction.parse({
      ...NARROW,
      changes: { acceptance: ["only a part of the first half"] },
    });
    const batch = t.heart.openBatch("app", t.session, [{ action }], false, false);
    t.db.run("UPDATE head_actions SET state = 'running' WHERE batch = ?", batch);
    await t.heart.resumeBatch(batch);
    expect(t.replans()).toBe(1);
    expect(t.today()).toEqual([remainder?.id]);
    expect(t.db.kvGet("grooming.pending:app")).toBe("{}");
    expect(t.heart.headNotes.get(t.session)?.join("\n")).toContain("APP-1 was split by the replan");
  });

  it("counts a card toward the day it is created on", async () => {
    let at = new Date(2026, 11, 19, 23, 59);
    const t = groomingSetup([], () => at);
    t.settings.update({ loops: { dailyCardCap: 1 } });
    // Let through before midnight; the card is created after it.
    const list = t.backend.listCards.bind(t.backend);
    t.backend.listCards = async (...args: Parameters<typeof list>) => {
      at = new Date(2026, 11, 20, 0, 1);
      return list(...args);
    };
    await t.groom({ action: "create_cards", cards: [fresh("APP-7")] });
    expect(groomingCreated(t.db, "app", "2026-12-19")).toEqual([]);
    expect(groomingCreated(t.db, "app", "2026-12-20")).toHaveLength(1);
    await expect(t.groom({ action: "create_cards", cards: [fresh("APP-8")] })).rejects.toThrow(
      "the daily card cap (loops.dailyCardCap = 1) is reached",
    );
  });

  it("refuses a creation let through before midnight when the day it is created on has no room", async () => {
    let at = new Date(2026, 11, 19, 23, 59);
    const t = groomingSetup([], () => at);
    t.settings.update({ loops: { dailyCardCap: 1 } });
    t.db.kvSet("grooming.created:app:2026-12-20", JSON.stringify({ created: ["APP-50"] }));
    const list = t.backend.listCards.bind(t.backend);
    t.backend.listCards = async (...args: Parameters<typeof list>) => {
      at = new Date(2026, 11, 20, 0, 1);
      return list(...args);
    };
    await expect(t.groom({ action: "create_cards", cards: [fresh("APP-7")] })).rejects.toThrow(
      "grooming created or is creating 1 card(s) in app on 2026-12-20",
    );
    expect(t.created()).toEqual([]);
    expect(t.notes().map((n) => n.title)).toEqual(["Grooming: create_cards refused"]);
    expect(t.db.kvGet("grooming.pending:app")).toBe("{}");
  });

  it("counts the cap per day", async () => {
    let at = new Date(2026, 11, 19, 23, 0);
    const t = groomingSetup([], () => at);
    t.settings.update({ loops: { dailyCardCap: 1 } });
    await t.groom({ action: "create_cards", cards: [fresh("APP-7")] });
    at = new Date(2026, 11, 20, 1, 0);
    await t.groom({ action: "create_cards", cards: [fresh("APP-8")] });
    expect(t.created()).toHaveLength(2);
  });

  it("leaves other chats' creations out of the cap", async () => {
    const t = groomingSetup([]);
    t.settings.update({ loops: { dailyCardCap: 1 } });
    await t.heart.execute("app", HeadAction.parse({ action: "create_cards", cards: [fresh("APP-7")] }));
    await t.groom({ action: "create_cards", cards: [fresh("APP-8")] });
    expect(groomingCreated(t.db, "app", groomingDay(t.heart.now()))).toHaveLength(1);
  });
});

describe("groomingRefusal", () => {
  const base = {
    project: "app",
    actionProject: "app",
    card: null,
    running: false,
    duplicateOf: null,
    createdToday: [],
    used: 0,
    cap: 5,
  };

  it("refuses to narrow a spec-backed card, whose scope and criteria are its spec's", () => {
    const card = Card.parse({
      ...newCard("APP-1", { writeScope: files(0, 4), acceptance: ["a", "b"] }),
      project: "app",
      status: "ready",
      createdAt: "2026-12-01T00:00:00.000Z",
      spec: { dir: "specs/001-app", phase: "US1" },
    });
    const action = HeadAction.parse({
      action: "update_card",
      card: "APP-1",
      changes: { acceptance: ["a"] },
      reason: "too large",
    });
    expect(groomingRefusal({ ...base, action, card })).toContain("APP-1 is spec-backed");
  });

  it("refuses a narrowing sent with changes the replan does not take", () => {
    const card = Card.parse({
      ...newCard("APP-1", { writeScope: files(0, 4), acceptance: ["a", "b"] }),
      project: "app",
      status: "ready",
      createdAt: "2026-12-01T00:00:00.000Z",
    });
    const action = HeadAction.parse({
      action: "update_card",
      card: "APP-1",
      changes: { acceptance: ["a"], dependsOn: ["APP-2"] },
      reason: "too large",
    });
    expect(groomingRefusal({ ...base, action, card })).toContain(
      "send dependsOn in an update_card of its own",
    );
  });

  it("refuses card creations in another project", () => {
    const action = HeadAction.parse({ action: "create_cards", project: "prey", cards: [fresh("APP-9")] });
    expect(groomingRefusal({ ...base, action })).toBe("grooming of app creates cards only in app");
  });
});

describe("narrows", () => {
  const card = Card.parse({
    ...newCard("APP-1", { writeScope: ["src/a.ts", "src/lib/**"], acceptance: ["one", "two"] }),
    project: "app",
    status: "ready",
    createdAt: "2026-12-01T00:00:00.000Z",
  });

  it("reads a replaced criterion as a narrowing, whatever the count", () => {
    expect(narrows(card, { acceptance: ["one", "half of two"] })).toBe(true);
  });

  it("reads a glob replaced by one of its files as a narrowing", () => {
    expect(narrows(card, { writeScope: ["src/a.ts", "src/lib/x.ts"] })).toBe(true);
  });

  it("reads added criteria, added entries and a file widened to a glob over it as no narrowing", () => {
    expect(narrows(card, { acceptance: ["one", "two", "three"] })).toBe(false);
    expect(narrows(card, { writeScope: ["src/*.ts", "src/lib/**", "docs/a.md"] })).toBe(false);
    expect(narrows(card, { title: "Renamed" })).toBe(false);
  });
});

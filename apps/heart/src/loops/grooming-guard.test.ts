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
  const env = setup(
    {
      respond: (opts) => {
        if (opts.instructions.includes("You are the boros replanner")) {
          replans++;
          return `\`\`\`boros-replan\n${JSON.stringify({ pieces: PIECES })}\n\`\`\``;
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
  return { ...env, session, status, notes, undo, groom, tool, created, replans: () => replans };
}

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
    t.backend.cards.set("app/APP-1", {
      ...(t.backend.cards.get("app/APP-1") as Card),
      acceptance: ["the first half works", "the second half works"],
      writeScope: files(0, 4),
    });
    await t.groom({
      action: "update_card",
      card: "APP-1",
      changes: { acceptance: ["the first half works"], writeScope: files(0, 2) },
      reason: "too large",
    });
    expect(t.replans()).toBe(1);
    const remainder = [...t.backend.cards.values()].find((c) => c.title === "Second half");
    expect(t.status("APP-1")).toBe("ready");
    expect(t.backend.cards.get("app/APP-1")?.writeScope.slice(0, 2)).toEqual(files(0, 2));
    expect(remainder?.dependsOn).toContain("APP-1");
    expect(groomingCreated(t.db, "app", groomingDay(t.heart.now()))).toEqual([remainder?.id]);
    expect(t.undo().map((u) => u.action)).toEqual(expect.arrayContaining(["update_card", "create_cards"]));
  });

  it("refuses to narrow a backlog card, which the replan splits when it is promoted", async () => {
    const t = groomingSetup(["backlog"]);
    t.backend.cards.set("app/APP-1", {
      ...(t.backend.cards.get("app/APP-1") as Card),
      acceptance: ["the first half works", "the second half works"],
    });
    await expect(
      t.groom({
        action: "update_card",
        card: "APP-1",
        changes: { acceptance: ["the first half works"] },
        reason: "too large",
      }),
    ).rejects.toThrow("a backlog card too large is split by the replan when it is promoted");
    expect(t.replans()).toBe(0);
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

  it("reserves its creations before any card is created", async () => {
    const t = groomingSetup([]);
    const seen: number[] = [];
    const create = t.backend.createCard.bind(t.backend);
    t.backend.createCard = async (...args: Parameters<typeof create>) => {
      seen.push(groomingUsed(t.db, "app", groomingDay(t.heart.now())));
      return create(...args);
    };
    await t.groom({ action: "create_cards", cards: [fresh("APP-7"), fresh("APP-8")] });
    expect(seen).toEqual([2, 3]);
    expect(groomingUsed(t.db, "app", groomingDay(t.heart.now()))).toBe(2);
  });

  it("counts a reservation a stopped heart left toward the cap", async () => {
    const t = groomingSetup([]);
    t.settings.update({ loops: { dailyCardCap: 2 } });
    const day = groomingDay(t.heart.now());
    t.db.kvSet(`grooming.created:app:${day}`, JSON.stringify({ created: [], pending: { stopped: 2 } }));
    await expect(t.groom({ action: "create_cards", cards: [fresh("APP-7")] })).rejects.toThrow(
      "the daily card cap (loops.dailyCardCap = 2) is reached",
    );
  });

  it("counts a card toward the day it is created on", async () => {
    let at = new Date(2026, 11, 19, 23, 59);
    const t = groomingSetup([], () => at);
    t.settings.update({ loops: { dailyCardCap: 1 } });
    const create = t.backend.createCard.bind(t.backend);
    t.backend.createCard = async (...args: Parameters<typeof create>) => {
      at = new Date(2026, 11, 20, 0, 1);
      return create(...args);
    };
    await t.groom({ action: "create_cards", cards: [fresh("APP-7")] });
    await expect(t.groom({ action: "create_cards", cards: [fresh("APP-8")] })).rejects.toThrow(
      "the daily card cap (loops.dailyCardCap = 1) is reached",
    );
    expect(groomingCreated(t.db, "app", "2026-12-20")).toHaveLength(1);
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

  it("refuses card creations in another project", () => {
    const action = HeadAction.parse({ action: "create_cards", project: "prey", cards: [fresh("APP-9")] });
    expect(groomingRefusal({ ...base, action })).toBe("grooming of app creates cards only in app");
  });
});

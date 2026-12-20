import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { newCard, setup, stopHeart } from "../../test/heart-setup";
import { groomingCreated, groomingDay, groomingRefusal, markGroomingSession } from "./grooming-guard";

afterEach(stopHeart);

/** A heart whose project `app` holds cards APP-1.. with the statuses given, and a grooming session to act from. */
function groomingSetup(statuses: Card["status"][], now?: () => Date) {
  const env = setup({ respond: () => "ok" }, undefined, now ? { now } : {});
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
  const groom = (action: unknown) => env.heart.execute("app", action as never, session);
  return { ...env, session, status, notes, groom };
}

const fresh = (id: string, extra: Partial<Card> = {}) =>
  newCard(id, { title: `New grooming card ${id}`, writeScope: [`lib/${id.toLowerCase()}/**`], ...extra });

describe("grooming guard (ADR 0104)", () => {
  it("lets grooming update a Ready card and cancel a backlog card", async () => {
    const t = groomingSetup(["ready", "backlog", "ready"]);
    await t.groom({ action: "update_card", card: "APP-1", changes: { title: "Narrowed" }, reason: "tidy" });
    await t.groom({ action: "cancel_card", card: "APP-2", reason: "duplicate of APP-3" });
    expect(t.backend.cards.get("app/APP-1")?.title).toBe("Narrowed");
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
    await expect(
      t.groom({ action: "promote_card", card: "APP-1", fields: {}, reason: "next" }),
    ).rejects.toThrow("grooming may only send create_cards, update_card and cancel_card, not promote_card");
    expect(t.status("APP-1")).toBe("backlog");
    expect(t.notes()).toEqual([
      {
        title: "Grooming: promote_card on APP-1 refused",
        detail: "grooming may only send create_cards, update_card and cancel_card, not promote_card",
      },
    ]);
  });

  it("guards nothing for a session that is not grooming", async () => {
    const t = groomingSetup(["in_progress"]);
    await t.heart.execute("app", {
      action: "update_card",
      card: "APP-1",
      changes: { title: "Renamed" },
      reason: "tidy",
    });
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

  it("refuses a cancel whose reason names no duplicate", async () => {
    const t = groomingSetup(["ready"]);
    await expect(t.groom({ action: "cancel_card", card: "APP-1", reason: "too large" })).rejects.toThrow(
      'grooming cancels only duplicates, with the reason "duplicate of <ID>"',
    );
    expect(t.status("APP-1")).toBe("ready");
  });

  it("narrows a card too large in place and creates its remainder depending on it", async () => {
    const t = groomingSetup(["ready"]);
    await t.groom({
      action: "update_card",
      card: "APP-1",
      changes: { acceptance: ["the first half works"] },
      reason: "too large: narrowed",
    });
    await t.groom({ action: "create_cards", cards: [fresh("APP-9", { dependsOn: ["APP-1"] })] });
    const remainder = [...t.backend.cards.values()].find((c) => c.title === "New grooming card APP-9");
    expect(t.status("APP-1")).toBe("ready");
    expect(t.backend.cards.get("app/APP-1")?.acceptance).toEqual(["the first half works"]);
    expect(remainder?.dependsOn).toContain("APP-1");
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

  it("refuses card creations past the daily card cap with that reason", async () => {
    const t = groomingSetup([]);
    t.settings.update({ loops: { dailyCardCap: 2 } });
    await t.groom({ action: "create_cards", cards: [fresh("APP-7"), fresh("APP-8")] });
    await expect(t.groom({ action: "create_cards", cards: [fresh("APP-9")] })).rejects.toThrow(
      "the daily card cap (loops.dailyCardCap = 2) is reached",
    );
    expect([...t.backend.cards.values()].filter((c) => c.title.startsWith("New grooming card"))).toHaveLength(
      2,
    );
    expect(t.notes().map((n) => n.title)).toEqual(["Grooming: create_cards refused"]);
  });

  it("counts the cap per day", async () => {
    let at = new Date(2026, 11, 19, 23, 0);
    const t = groomingSetup([], () => at);
    t.settings.update({ loops: { dailyCardCap: 1 } });
    await t.groom({ action: "create_cards", cards: [fresh("APP-7")] });
    at = new Date(2026, 11, 20, 1, 0);
    await t.groom({ action: "create_cards", cards: [fresh("APP-8")] });
    expect([...t.backend.cards.values()].filter((c) => c.title.startsWith("New grooming card"))).toHaveLength(
      2,
    );
  });

  it("leaves other chats' creations out of the cap", async () => {
    const t = groomingSetup([]);
    t.settings.update({ loops: { dailyCardCap: 1 } });
    await t.heart.execute("app", { action: "create_cards", cards: [fresh("APP-7")] } as never);
    await t.groom({ action: "create_cards", cards: [fresh("APP-8")] });
    expect(groomingCreated(t.db, "app", groomingDay(t.heart.now()))).toHaveLength(1);
  });
});

describe("groomingRefusal", () => {
  const base = {
    project: "app",
    actionProject: "app",
    card: null,
    duplicateOf: null,
    createdToday: [],
    cap: 5,
  };

  it("refuses card creations in another project", () => {
    expect(
      groomingRefusal({ ...base, action: { action: "create_cards", project: "prey", cards: [] } as never }),
    ).toBe("grooming of app creates cards only in app");
  });
});

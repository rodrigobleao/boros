import { Card, type CardStatus, type Project } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { Db } from "../db/database";
import { type UndoDeps, undoAction } from "./undo";
import { UndoLog } from "./undo-log";

const card = (status: CardStatus): Card =>
  Card.parse({
    id: "APP-1",
    project: "app",
    repo: "web",
    title: "Card APP-1",
    type: "fix",
    risk: "low",
    version: "v1",
    status,
    skills: [],
    dependsOn: [],
    consumes: [],
    produces: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    writeScope: ["src/**"],
    tokenBudget: 300000,
    acceptance: ["it works"],
  });

/** The undo of a close_card recorded when the card had `before`, with the card now `current`. */
function closed(before: CardStatus, current: CardStatus = "done") {
  const log = new UndoLog(new Db(":memory:"));
  log.record({
    project: "app",
    card: "APP-1",
    action: "close_card",
    summary: "Close APP-1",
    before: card(before),
  });
  const done: string[] = [];
  const deps: UndoDeps = {
    log,
    project: () => ({ slug: "app" }) as Project,
    findCard: async () => card(current),
    running: () => false,
    cancel: async () => {
      done.push("cancel");
    },
    restore: async () => {
      done.push("restore");
    },
    retry: async () => {
      done.push("retry");
    },
    setStatus: async (_project, _card, status) => {
      done.push(`status ${status}`);
    },
    comment: async () => {
      done.push("comment");
    },
  };
  return { done, undo: () => undoAction(deps, "U-1") };
}

describe("undoing close_card", () => {
  it.each(["backlog", "ready", "blocked"] as const)("restores a %s card to that status", async (status) => {
    const t = closed(status);
    const entry = await t.undo();
    expect(t.done).toEqual([`status ${status}`, "comment"]);
    expect(entry.undoNote).toBe(`APP-1 is ${status} again.`);
  });

  it.each(["in_progress", "review", "needs_decision", "awaiting_approval"] as const)(
    "puts a card that was %s back in Ready, as its fang is gone",
    async (status) => {
      const t = closed(status);
      const entry = await t.undo();
      expect(t.done).toEqual(["retry", "comment"]);
      expect(entry.undoNote).toBe("APP-1 is back in Ready.");
    },
  );

  it("refuses when the card is no longer done", async () => {
    const t = closed("blocked", "ready");
    await expect(t.undo()).rejects.toThrow("APP-1 is ready, not done");
    expect(t.done).toEqual([]);
  });
});

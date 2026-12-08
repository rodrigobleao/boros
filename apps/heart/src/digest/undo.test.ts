import { Card, type Project, type UndoEntry } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { type UndoDeps, undoAction } from "./undo";
import type { UndoLog } from "./undo-log";

const card = (status: Card["status"]): Card =>
  Card.parse({
    id: "APP-1",
    project: "app",
    repo: "web",
    title: "Idea",
    type: "feat",
    risk: "low",
    version: "v1",
    status,
    priorityCritical: false,
    skills: [],
    dependsOn: [],
    consumes: [],
    produces: [],
    references: [],
    writeScope: status === "backlog" ? [] : ["src/**"],
    acceptance: status === "backlog" ? [] : ["it works"],
    tokenBudget: 300_000,
    createdAt: "2026-12-08T00:00:00Z",
  });

/** An `update_card` entry made while the card was `before`, undone when it is `now`. */
function undoUpdate(before: Card["status"], now: Card["status"]) {
  const restored: Card[] = [];
  const entry: UndoEntry = {
    id: "U-1",
    project: "app",
    card: "APP-1",
    action: "update_card",
    summary: "Update APP-1",
    at: "2026-12-08T00:00:00Z",
    undoable: true,
    undoneAt: null,
    undoNote: null,
  };
  const log = {
    get: () => ({ entry, before: card(before) }),
    markUndone: () => entry,
  } as unknown as UndoLog;
  const deps: UndoDeps = {
    log,
    project: (slug): Project => ({ slug, name: slug, repos: [] }) as unknown as Project,
    findCard: async () => card(now),
    running: () => false,
    cancel: async () => {},
    restore: async (_project, c) => {
      restored.push(c);
    },
    retry: async () => {},
    comment: async () => {},
  };
  return { run: () => undoAction(deps, "U-1"), restored };
}

describe("undoing an update_card", () => {
  it("restores a backlog card that is still in the backlog", async () => {
    const t = undoUpdate("backlog", "backlog");
    await t.run();
    expect(t.restored.map((c) => c.status)).toEqual(["backlog"]);
  });

  it("refuses to give a promoted card its backlog fields back", async () => {
    const t = undoUpdate("backlog", "ready");
    await expect(t.run()).rejects.toThrow("APP-1 left the backlog since U-1: undo its promotion first");
    expect(t.restored).toEqual([]);
  });

  it("refuses to give a card returned to the backlog its planned fields", async () => {
    const t = undoUpdate("ready", "backlog");
    await expect(t.run()).rejects.toThrow("APP-1 is back in the backlog since U-1");
    expect(t.restored).toEqual([]);
  });
});

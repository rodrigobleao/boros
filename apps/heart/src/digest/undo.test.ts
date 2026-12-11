import { Card, type CardStatus, type Project, type UndoEntry } from "@boros/shared";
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
    writeScope: status === "backlog" ? [] : ["src/**"],
    tokenBudget: 300000,
    acceptance: status === "backlog" ? [] : ["it works"],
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

/** An `update_card` entry made while the card was `before`, undone when it is `now`. */
function undoUpdate(before: CardStatus, now: CardStatus) {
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
    setStatus: async () => {},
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

/** The undo of a sweep item's promote or drop (HEART-126), with the promoted card now `current`. */
function sweptAction(action: "promote_sweep_item" | "drop_sweep_item", current: CardStatus = "ready") {
  const log = new UndoLog(new Db(":memory:"));
  log.record({ project: "app", card: "APP-1", action, summary: "sweep #3", before: null });
  const done: string[] = [];
  const deps: UndoDeps = {
    log,
    project: () => ({ slug: "app" }) as Project,
    findCard: async () => {
      done.push("find");
      return card(current);
    },
    running: () => false,
    cancel: async () => {
      done.push("cancel");
    },
    restore: async () => {},
    retry: async () => {},
    setStatus: async () => {},
    comment: async () => {},
    reopenSweepItem: (entry) => {
      done.push(`reopen ${entry.id}`);
      return "sweep #3 is back in the sweep ledger.";
    },
  };
  return { done, deps, undo: () => undoAction(deps, "U-1") };
}

describe("undoing a sweep item's promote or drop (HEART-126)", () => {
  it("sends a dropped item back to the ledger without touching any card", async () => {
    const t = sweptAction("drop_sweep_item");
    const entry = await t.undo();
    expect(t.done).toEqual(["reopen U-1"]);
    expect(entry.undoNote).toBe("sweep #3 is back in the sweep ledger.");
  });

  it("cancels the promoted card, then sends the item back to the ledger", async () => {
    const t = sweptAction("promote_sweep_item");
    const entry = await t.undo();
    expect(t.done).toEqual(["find", "cancel", "reopen U-1"]);
    expect(entry.undoNote).toBe("APP-1 was cancelled. sweep #3 is back in the sweep ledger.");
  });

  it("keeps the item promoted when its card already merged", async () => {
    const t = sweptAction("promote_sweep_item", "done");
    await expect(t.undo()).rejects.toThrow("APP-1 is already merged");
    expect(t.done).toEqual(["find"]);
  });

  it("refuses without a sweep ledger to send the item back to", async () => {
    const t = sweptAction("drop_sweep_item");
    delete t.deps.reopenSweepItem;
    await expect(t.undo()).rejects.toThrow("cannot be undone here");
  });
});

describe("undoing operator actions (HEART-77)", () => {
  /** An operator action's entry, undone with a fake operate that answers `result`. */
  function operated(
    action: UndoEntry["action"],
    subject: string,
    result: Awaited<ReturnType<NonNullable<UndoDeps["operate"]>>>,
  ) {
    const log = new UndoLog(new Db(":memory:"));
    log.record({ project: "app", card: subject, action, summary: `${action} for a reason`, before: null });
    const sent: unknown[] = [];
    const deps: UndoDeps = {
      log,
      project: () => ({ slug: "app" }) as Project,
      findCard: async () => card("ready"),
      running: () => false,
      cancel: async () => {},
      restore: async () => {},
      retry: async () => {},
      setStatus: async () => {},
      comment: async () => {},
      operate: async (a) => {
        sent.push(a);
        return result;
      },
    };
    return { log, sent, undo: () => undoAction(deps, "U-1") };
  }
  const ok = { ok: true as const, changes: "done it", undo: null };

  it.each([
    ["eat", "bask"],
    ["bask", "eat"],
    ["pause_interviews", "resume_interviews"],
    ["resume_interviews", "pause_interviews"],
  ] as const)("undoes %s with %s on the same project", async (action, inverse) => {
    const t = operated(action, "app", ok);
    const entry = await t.undo();
    expect(t.sent).toEqual([
      { action: inverse, project: "app", reason: `The user undid U-1: ${action} for a reason` },
    ]);
    expect(entry.undoNote).toBe("done it");
  });

  it.each([
    ["skip_interview", "requeue_interview"],
    ["requeue_interview", "skip_interview"],
  ] as const)("undoes %s with %s on the same card", async (action, inverse) => {
    const t = operated(action, "APP-2", ok);
    await t.undo();
    expect(t.sent).toEqual([
      {
        action: inverse,
        project: "app",
        card: "APP-2",
        reason: `The user undid U-1: ${action} for a reason`,
      },
    ]);
  });

  it("refuses with the inverse's reason and leaves the entry open", async () => {
    const t = operated("eat", "app", { ok: false, refused: "app is not eating: there is nothing to bask" });
    await expect(t.undo()).rejects.toThrow("U-1 cannot be undone: app is not eating");
    expect(t.log.get("U-1")?.entry.undoneAt).toBeNull();
  });

  it.each(["bite", "resume_quota"] as const)("records %s without undo", async (action) => {
    const t = operated(action, "APP-2", ok);
    expect(t.log.get("U-1")?.entry.undoable).toBe(false);
    await expect(t.undo()).rejects.toThrow(`U-1 (${action}) cannot be undone`);
    expect(t.sent).toEqual([]);
  });
});

describe("undoing operator card actions (HEART-156)", () => {
  /** An entry recorded with `before`, undone against `current`; what the undo restored. */
  function recorded(action: UndoEntry["action"], before: Card | null, current: Card) {
    const log = new UndoLog(new Db(":memory:"));
    log.record({ project: "app", card: "APP-1", action, summary: `${action} for a reason`, before });
    const restored: Card[] = [];
    const cancelled: string[] = [];
    const deps: UndoDeps = {
      log,
      project: () => ({ slug: "app" }) as Project,
      findCard: async () => current,
      running: () => false,
      cancel: async (_project, c) => {
        cancelled.push(c.id);
      },
      restore: async (_project, c) => {
        restored.push(c);
      },
      retry: async () => {},
      setStatus: async () => {},
      comment: async () => {},
    };
    return { log, restored, cancelled, undo: () => undoAction(deps, "U-1") };
  }

  it("records a reply to a reviewer without undo: it stays sent", async () => {
    const t = recorded("reply_reviewer", null, card("in_progress"));
    expect(t.log.get("U-1")?.entry.undoable).toBe(false);
    await expect(t.undo()).rejects.toThrow(
      "U-1 (reply_reviewer) cannot be undone: a reply to a reviewer stays sent",
    );
  });

  it("gives a card its previous version back when its version change is undone", async () => {
    const t = recorded("update_card", card("ready"), { ...card("ready"), version: "v2" });
    await t.undo();
    expect(t.restored.map((c) => c.version)).toEqual(["v1"]);
  });

  it("cancels a card retried with an instruction when the retry is undone", async () => {
    const t = recorded("retry_card", card("blocked"), card("ready"));
    await t.undo();
    expect(t.cancelled).toEqual(["APP-1"]);
  });
});

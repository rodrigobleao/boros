import type { Card } from "@boros/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  approveMerge,
  type BoardDeps,
  biteCard,
  confirmHeadAction,
  retryBlocked,
  saveEdit,
} from "./board-actions";
import { OptimisticBoard, viewBoard } from "./board-optimistic";
import { editForm } from "./card-edit";

const card: Card = {
  id: "A-1",
  title: "Old",
  project: "demo",
  repo: "app",
  type: "feat",
  risk: "low",
  status: "ready",
  version: "v1",
  priorityCritical: false,
  skills: [],
  dependsOn: [],
  consumes: [],
  produces: [],
  writeScope: ["src/**"],
  tokenBudget: 1000,
  acceptance: ["works"],
  createdAt: "2026-01-01T00:00:00.000Z",
  references: [],
};

function setup(answer: (method: string, path: string, body?: unknown) => Promise<unknown>) {
  const board = new OptimisticBoard({ load: async () => [] });
  const deps: BoardDeps = { board, request: vi.fn(answer), refresh: vi.fn(async () => {}) };
  const notices = () => board.notices("demo").map((n) => n.text);
  return { board, deps, notices };
}

const never = () => new Promise<never>(() => {});

describe("the board's actions", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("bites a card and keeps it waiting for its new status", async () => {
    const t = setup(async () => ({ reply: "Next: A-1 Old (feat, v1)." }));
    await biteCard(t.deps, "demo", "A-1");
    expect(t.deps.request).toHaveBeenCalledWith("POST", "/api/command", {
      project: "demo",
      command: "bite",
      arg: "A-1",
    });
    expect(t.board.changes("demo")).toEqual([{ kind: "bite", cardId: "A-1" }]);
  });

  it("rolls a refused bite back with the heart's reason", async () => {
    const t = setup(async () => ({ reply: "A-1 cannot start yet: it waits for B-2 (ready)." }));
    await biteCard(t.deps, "demo", "A-1");
    expect(t.board.changes("demo")).toEqual([]);
    expect(t.notices()).toEqual(["A-1 cannot start yet: it waits for B-2 (ready)."]);
  });

  it("rolls a bite the heart refused back with its reason", async () => {
    const text = "A-1 cannot start: a kill switch is engaged.";
    const t = setup(async () => ({
      reply: text,
      bite: { outcome: "refused", card: "A-1", text, startsWhen: null, startsAt: null },
    }));
    await biteCard(t.deps, "demo", "A-1");
    expect(t.board.changes("demo")).toEqual([]);
    expect(t.notices()).toEqual([text]);
  });

  it("queues a bite the heart deferred, with its reason and no notice", async () => {
    const text = "A-1 waits: boros is updating. It starts by itself after the update restart.";
    const t = setup(async () => ({
      reply: text,
      bite: {
        outcome: "deferred",
        card: "A-1",
        text,
        startsWhen: "after the update restart",
        startsAt: null,
      },
    }));
    await biteCard(t.deps, "demo", "A-1");
    expect(t.board.changes("demo")).toEqual([{ kind: "queue", reason: text, cardId: "A-1" }]);
    expect(t.deps.refresh).toHaveBeenCalledWith("demo");
    expect(t.notices()).toEqual([]);
  });

  it("keeps a bite the heart started waiting for its new status", async () => {
    const text = "Next: A-1 Old (feat, v1).";
    const t = setup(async () => ({
      reply: text,
      bite: { outcome: "started", card: "A-1", text, startsWhen: null, startsAt: null },
    }));
    await biteCard(t.deps, "demo", "A-1");
    expect(t.board.changes("demo")).toEqual([{ kind: "bite", cardId: "A-1" }]);
    expect(t.notices()).toEqual([]);
  });

  it("rolls a bite back when the heart's answer has no reply", async () => {
    const t = setup(async () => null);
    await biteCard(t.deps, "demo", "A-1");
    expect(t.notices()).toEqual(["A-1: the heart did not answer the bite"]);
  });

  it("keeps an accepted approval waiting", async () => {
    const t = setup(async () => ({ ok: true }));
    await approveMerge(t.deps, "demo", "A-1");
    expect(t.board.changes("demo")).toEqual([{ kind: "approve", cardId: "A-1" }]);
  });

  it("shows no error when the same merge is approved twice", async () => {
    const t = setup(async () => ({ ok: true }));
    await approveMerge(t.deps, "demo", "A-1");
    await approveMerge(t.deps, "demo", "A-1");
    expect(t.notices()).toEqual([]);
    expect(t.board.changes("demo")).toEqual([{ kind: "approve", cardId: "A-1" }]);
  });

  it("rolls back an approval the heart was not waiting for", async () => {
    const t = setup(async () => ({ ok: false }));
    await approveMerge(t.deps, "demo", "A-1");
    expect(t.notices()).toEqual(["A-1: the heart is not waiting to merge this card"]);
  });

  it("changes nothing when the user cancels a retry", async () => {
    const t = setup(never);
    await retryBlocked(t.deps, "demo", "A-1", () => false);
    expect(t.board.changes("demo")).toEqual([]);
    expect(t.deps.request).not.toHaveBeenCalled();
  });

  it("shows a confirmed retry at once", () => {
    const t = setup(never);
    void retryBlocked(t.deps, "demo", "A-1", () => true);
    expect(t.board.changes("demo")).toEqual([{ kind: "retry", cardId: "A-1" }]);
  });

  it("rolls back a retry the heart refuses", async () => {
    const t = setup(async () => {
      throw new Error("A-1 is ready, not blocked");
    });
    await retryBlocked(t.deps, "demo", "A-1", () => true);
    expect(t.notices()).toEqual(["A-1 is ready, not blocked"]);
  });

  it("shows an edit's changed values while it is saved, then ends once the board is refreshed", async () => {
    let answer: () => void = () => {};
    const t = setup(() => new Promise<void>((resolve) => (answer = resolve)));
    const saving = saveEdit(t.deps, "demo", card, { ...editForm(card), title: "New" });
    expect(viewBoard([card], t.board.changes("demo")).cards[0]?.title).toBe("New");
    answer();
    await saving;
    expect(t.deps.refresh).toHaveBeenCalledWith("demo");
    expect(t.board.changes("demo")).toEqual([]);
  });

  it("sends nothing for an edit without changes", async () => {
    const t = setup(never);
    await saveEdit(t.deps, "demo", card, editForm(card));
    expect(t.deps.request).not.toHaveBeenCalled();
    expect(t.board.changes("demo")).toEqual([]);
  });

  it.each([
    ["promote_card", "promote"],
    ["retry_card", "retry"],
    ["cancel_card", "cancel"],
  ])("shows a confirmed %s at once", (action, kind) => {
    const t = setup(never);
    void confirmHeadAction(t.deps, {
      id: "p1",
      project: "demo",
      action: { action, card: "A-1" } as { action: string },
    });
    expect(t.board.changes("demo")).toEqual([{ kind, cardId: "A-1" }]);
    expect(t.deps.request).toHaveBeenCalledWith("POST", "/api/actions/p1/approve");
  });

  it("only sends a head action the board does not preview", async () => {
    const t = setup(async () => ({ ok: true }));
    await confirmHeadAction(t.deps, { id: "p1", project: "demo", action: { action: "reply_fang" } });
    expect(t.deps.request).toHaveBeenCalledWith("POST", "/api/actions/p1/approve");
    expect(t.board.changes("demo")).toEqual([]);
  });

  it("rolls back a refused head action and still fails for its own caller", async () => {
    const t = setup(async () => {
      throw new Error("demo has no card A-1");
    });
    const confirming = confirmHeadAction(t.deps, {
      id: "p1",
      project: "demo",
      action: { action: "cancel_card", card: "A-1" } as { action: string },
    });
    await expect(confirming).rejects.toThrow("demo has no card A-1");
    expect(t.board.changes("demo")).toEqual([]);
    expect(t.notices()).toEqual(["A-1: demo has no card A-1"]);
  });
});

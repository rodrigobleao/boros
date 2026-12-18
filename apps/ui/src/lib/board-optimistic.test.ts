import type { Card, CardStatus } from "@boros/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type Change,
  CONFIRM_TIMEOUT_MS,
  OptimisticBoard,
  POLL_MS,
  type Reply,
  viewBoard,
} from "./board-optimistic";
import { cardActions } from "./card-details";

function card(id: string, status: CardStatus, extra: Partial<Card> = {}): Card {
  return {
    id,
    title: `Card ${id}`,
    project: "demo",
    repo: "app",
    type: "feat",
    risk: "low",
    status,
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
    ...extra,
  };
}

/** A heart whose card list the test controls, and requests it answers by hand. */
function setup(...cards: Card[]) {
  const heart = { cards };
  const load = vi.fn(async () => heart.cards);
  const board = new OptimisticBoard({ load });
  const view = () => viewBoard(heart.cards, board.changes("demo"));
  const shown = (id: string) => view().cards.find((c) => c.id === id);
  const notices = () => board.notices("demo").map((n) => n.text);
  return { heart, load, board, view, shown, notices };
}

function request() {
  let resolve: (reply: Reply) => void = () => {};
  let reject: (e: Error) => void = () => {};
  const promise = new Promise<Reply>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { send: () => promise, resolve, reject };
}

const never = () => new Promise<Reply>(() => {});
const BITE: Change = { kind: "bite" };

describe("the board's optimistic changes", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    ["bite", "ready", "in_progress"],
    ["retry", "blocked", "ready"],
    ["promote", "backlog", "ready"],
    ["approve", "awaiting_approval", "merging"],
  ] as const)("shows a %s of a %s card as %s with a loader at once", (kind, from, to) => {
    const t = setup(card("A-1", from));
    void t.board.run("demo", "A-1", { kind }, never);
    expect(t.shown("A-1")?.status).toBe(to);
    expect(t.view().pending.has("A-1")).toBe(true);
  });

  it("takes a card out of its backlog lane when it is promoted", () => {
    const t = setup(card("A-1", "backlog", { backlog: "long-term" }));
    void t.board.run("demo", "A-1", { kind: "promote" }, never);
    expect(t.shown("A-1")?.backlog).toBeUndefined();
  });

  it("removes a cancelled card at once and reports it as being removed", () => {
    const t = setup(card("A-1", "ready"));
    void t.board.run("demo", "A-1", { kind: "cancel" }, never);
    expect(t.shown("A-1")).toBeUndefined();
    expect(t.view().removing).toEqual(["A-1"]);
  });

  it("shows an edit's new values with a loader at once", () => {
    const t = setup(card("A-1", "ready"));
    void t.board.run("demo", "A-1", { kind: "edit", changes: { title: "New", tokenBudget: 5 } }, never);
    expect(t.shown("A-1")).toMatchObject({ title: "New", tokenBudget: 5, status: "ready" });
    expect(t.view().pending.has("A-1")).toBe(true);
  });

  it("shows an edited lane on a backlog card", () => {
    const t = setup(card("A-1", "backlog", { backlog: "near-term" }));
    void t.board.run("demo", "A-1", { kind: "edit", changes: { lane: "long-term" } }, never);
    expect(t.shown("A-1")?.backlog).toBe("long-term");
  });

  it("leaves other projects alone", () => {
    const t = setup(card("A-1", "ready"));
    void t.board.run("other", "A-1", BITE, never);
    expect(t.shown("A-1")?.status).toBe("ready");
  });

  it("drops the loader as soon as the card list shows the new status", () => {
    const t = setup(card("A-1", "ready"));
    void t.board.run("demo", "A-1", BITE, never);
    t.heart.cards = [card("A-1", "review")];
    expect(t.view().pending.size).toBe(0);
    expect(t.shown("A-1")?.status).toBe("review");
  });

  it("forgets a confirmed change, so it never times out", async () => {
    const t = setup(card("A-1", "ready"));
    void t.board.run("demo", "A-1", BITE, never);
    t.board.observe("demo", [card("A-1", "in_progress")]);
    await vi.advanceTimersByTimeAsync(CONFIRM_TIMEOUT_MS);
    expect(t.board.changes("demo")).toEqual([]);
    expect(t.notices()).toEqual([]);
  });

  it("asks the heart for the cards while a change waits, and confirms from the answer", async () => {
    const t = setup(card("A-1", "ready"));
    void t.board.run("demo", "A-1", BITE, never);
    t.heart.cards = [card("A-1", "in_progress")];
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(t.board.changes("demo")).toEqual([]);
  });

  it("stops asking for the cards once nothing waits", async () => {
    const t = setup(card("A-1", "ready"));
    void t.board.run("demo", "A-1", BITE, never);
    t.board.observe("demo", [card("A-1", "in_progress")]);
    await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    expect(t.load).not.toHaveBeenCalled();
  });

  it("confirms a cancel only when the card is cancelled or gone", () => {
    const t = setup(card("A-1", "in_progress"));
    void t.board.run("demo", "A-1", { kind: "cancel" }, never);
    t.board.observe("demo", [card("A-1", "review")]);
    expect(t.board.changes("demo")).toHaveLength(1);
    t.board.observe("demo", [card("A-1", "cancelled")]);
    expect(t.board.changes("demo")).toEqual([]);
  });

  it("confirms an edit when the card list holds the new values", () => {
    const t = setup(card("A-1", "ready"));
    void t.board.run("demo", "A-1", { kind: "edit", changes: { title: "New" } }, never);
    t.board.observe("demo", [card("A-1", "ready", { title: "New" })]);
    expect(t.board.changes("demo")).toEqual([]);
  });

  it("keeps a priority-only edit pending until the card shows the priority", () => {
    const t = setup(card("A-1", "ready"));
    void t.board.run("demo", "A-1", { kind: "edit", changes: { priority: "high" } }, never);
    t.board.observe("demo", [card("A-1", "ready")]);
    expect(t.board.changes("demo")).toHaveLength(1);
    expect(t.shown("A-1")?.priority).toBe("high");
    t.board.observe("demo", [card("A-1", "ready", { priority: "high" })]);
    expect(t.board.changes("demo")).toEqual([]);
  });

  it("keeps a rank-only edit pending until the card shows the rank", () => {
    const t = setup(card("A-1", "ready"));
    void t.board.run("demo", "A-1", { kind: "edit", changes: { rank: 2 } }, never);
    t.board.observe("demo", [card("A-1", "ready", { rank: 1 })]);
    expect(t.board.changes("demo")).toHaveLength(1);
    t.board.observe("demo", [card("A-1", "ready", { rank: 2 })]);
    expect(t.board.changes("demo")).toEqual([]);
  });

  it("confirms removing a rank by a card with rank null or without one", () => {
    const t = setup(card("A-1", "ready", { rank: 3 }));
    void t.board.run("demo", "A-1", { kind: "edit", changes: { rank: null } }, never);
    t.board.observe("demo", [card("A-1", "ready", { rank: 3 })]);
    expect(t.board.changes("demo")).toHaveLength(1);
    t.board.observe("demo", [card("A-1", "ready", { rank: null })]);
    expect(t.board.changes("demo")).toEqual([]);
    void t.board.run("demo", "A-1", { kind: "edit", changes: { rank: null } }, never);
    t.board.observe("demo", [card("A-1", "ready")]);
    expect(t.board.changes("demo")).toEqual([]);
  });

  it("ends a change when the reply confirms it", async () => {
    const t = setup(card("A-1", "ready"));
    await t.board.run("demo", "A-1", { kind: "edit", changes: { title: "New" } }, async () => ({
      kind: "confirmed",
    }));
    expect(t.board.changes("demo")).toEqual([]);
  });

  it("keeps the loader past 30 seconds once the heart accepted an approval", async () => {
    const t = setup(card("A-1", "awaiting_approval"));
    await t.board.run("demo", "A-1", { kind: "approve" }, async () => ({ kind: "accepted" }));
    await vi.advanceTimersByTimeAsync(CONFIRM_TIMEOUT_MS * 2);
    expect(t.view().pending.has("A-1")).toBe(true);
    expect(t.notices()).toEqual([]);
    t.heart.cards = [card("A-1", "done")];
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(t.board.changes("demo")).toEqual([]);
  });

  it("shows an approved card merging at once, without its Approve button", () => {
    const t = setup(card("A-1", "awaiting_approval"));
    void t.board.run("demo", "A-1", { kind: "approve" }, never);
    const shown = t.shown("A-1");
    expect(shown?.status).toBe("merging");
    expect(shown && cardActions(shown)).not.toContain("approve");
  });

  it("ends an approval once the heart reports the card merging", async () => {
    const t = setup(card("A-1", "awaiting_approval"));
    await t.board.run("demo", "A-1", { kind: "approve" }, async () => ({ kind: "accepted" }));
    t.heart.cards = [card("A-1", "merging")];
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(t.board.changes("demo")).toEqual([]);
    expect(t.shown("A-1")?.status).toBe("merging");
  });

  it("shows a failed merge as the heart reports it, out of merging", async () => {
    const t = setup(card("A-1", "awaiting_approval"));
    await t.board.run("demo", "A-1", { kind: "approve" }, async () => ({ kind: "accepted" }));
    t.heart.cards = [card("A-1", "blocked")];
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(t.shown("A-1")?.status).toBe("blocked");
    expect(t.view().pending.has("A-1")).toBe(false);
  });

  it("rolls back a refused change and gives the reason with the card id", async () => {
    const t = setup(card("A-1", "ready"));
    await t.board.run("demo", "A-1", BITE, async () => ({ kind: "refused", reason: "it waits for B-2" }));
    expect(t.shown("A-1")?.status).toBe("ready");
    expect(t.view().pending.size).toBe(0);
    expect(t.notices()).toEqual(["A-1: it waits for B-2"]);
  });

  it("does not repeat the card id when the reason starts with it", async () => {
    const t = setup(card("A-1", "ready"));
    await t.board.run("demo", "A-1", BITE, async () => ({ kind: "refused", reason: "A-1 is blocked." }));
    expect(t.notices()).toEqual(["A-1 is blocked."]);
  });

  it("rolls back an edit's values on an HTTP error", async () => {
    const t = setup(card("A-1", "ready"));
    const r = request();
    const run = t.board.run("demo", "A-1", { kind: "edit", changes: { title: "New" } }, r.send);
    r.reject(new Error("cannot edit demo/A-1"));
    await run;
    expect(t.shown("A-1")?.title).toBe("Card A-1");
    expect(t.notices()).toEqual(["A-1: cannot edit demo/A-1"]);
  });

  it("rolls back a change the heart does not confirm within 30 seconds", async () => {
    const t = setup(card("A-1", "blocked"));
    void t.board.run("demo", "A-1", { kind: "retry" }, async () => ({ kind: "sent" }));
    await vi.advanceTimersByTimeAsync(CONFIRM_TIMEOUT_MS - 1);
    expect(t.shown("A-1")?.status).toBe("ready");
    await vi.advanceTimersByTimeAsync(1);
    expect(t.shown("A-1")?.status).toBe("blocked");
    expect(t.notices()).toEqual(["A-1: the heart did not confirm within 30 seconds"]);
  });

  it("says why the board could not be loaded when a change times out", async () => {
    const t = setup(card("A-1", "ready"));
    t.load.mockRejectedValue(new Error("offline"));
    void t.board.run("demo", "A-1", BITE, async () => ({ kind: "sent" }));
    await vi.advanceTimersByTimeAsync(CONFIRM_TIMEOUT_MS);
    expect(t.notices()).toEqual([
      "A-1: the heart did not confirm within 30 seconds (could not load the board: offline)",
    ]);
  });

  it("says the heart is not answering when a request gets no answer within 30 seconds", async () => {
    const t = setup(card("A-1", "ready"));
    void t.board.run("demo", "A-1", BITE, never);
    await vi.advanceTimersByTimeAsync(CONFIRM_TIMEOUT_MS - 1);
    expect(t.notices()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(t.shown("A-1")?.status).toBe("ready");
    expect(t.notices()).toEqual(["A-1: the heart is not answering"]);
  });

  describe("the three answers to a bite", () => {
    it("started: shows the card in progress until the cards show it", async () => {
      const t = setup(card("A-1", "ready"));
      await t.board.run("demo", "A-1", BITE, async () => ({ kind: "sent" }));
      expect(t.shown("A-1")?.status).toBe("in_progress");
      t.heart.cards = [card("A-1", "in_progress")];
      t.board.observe("demo", t.heart.cards);
      expect(t.view().pending.size).toBe(0);
      expect(t.notices()).toEqual([]);
    });

    it("refused: rolls the card back with the heart's reason", async () => {
      const t = setup(card("A-1", "ready"));
      await t.board.run("demo", "A-1", BITE, async () => ({
        kind: "refused",
        reason: "A-1 cannot start: a kill switch is engaged.",
      }));
      expect(t.shown("A-1")?.status).toBe("ready");
      expect(t.shown("A-1")?.startQueue).toBeUndefined();
      expect(t.notices()).toEqual(["A-1 cannot start: a kill switch is engaged."]);
    });

    it("deferred: shows the card queued with its reason and never a timeout notice", async () => {
      const t = setup(card("A-1", "ready"));
      const reason = "A-1 waits: boros is updating. It starts by itself after the update restart.";
      await t.board.run("demo", "A-1", BITE, async () => ({ kind: "deferred", reason }));
      expect(t.shown("A-1")?.status).toBe("ready");
      expect(t.shown("A-1")?.startQueue?.reason).toBe(reason);
      await vi.advanceTimersByTimeAsync(CONFIRM_TIMEOUT_MS * 3);
      expect(t.notices()).toEqual([]);
    });

    it("deferred: keeps the card queued once the cards show it queued", async () => {
      const t = setup(card("A-1", "ready"));
      await t.board.run("demo", "A-1", BITE, async () => ({ kind: "deferred", reason: "after the restart" }));
      t.heart.cards = [card("A-1", "ready", { startQueue: { position: 2, reason: "after the restart" } })];
      t.board.observe("demo", t.heart.cards);
      expect(t.view().pending.size).toBe(0);
      expect(t.shown("A-1")?.startQueue?.position).toBe(2);
    });

    it("deferred: moves to in progress when the card starts, without another bite", async () => {
      const t = setup(card("A-1", "ready"));
      await t.board.run("demo", "A-1", BITE, async () => ({ kind: "deferred", reason: "after the restart" }));
      t.heart.cards = [card("A-1", "in_progress")];
      t.board.observe("demo", t.heart.cards);
      expect(t.shown("A-1")?.status).toBe("in_progress");
      expect(t.view().pending.size).toBe(0);
      expect(t.notices()).toEqual([]);
    });
  });

  it("ignores an answer that arrives after the change timed out", async () => {
    const t = setup(card("A-1", "ready"));
    const r = request();
    const run = t.board.run("demo", "A-1", BITE, r.send);
    await vi.advanceTimersByTimeAsync(CONFIRM_TIMEOUT_MS);
    r.reject(new Error("late"));
    await run;
    expect(t.notices()).toHaveLength(1);
  });

  it("keeps a newer change of a card when the older request fails", async () => {
    const t = setup(card("A-1", "blocked"));
    const r = request();
    const run = t.board.run("demo", "A-1", { kind: "retry" }, r.send);
    void t.board.run("demo", "A-1", { kind: "cancel" }, never);
    r.reject(new Error("old"));
    await run;
    expect(t.view().removing).toEqual(["A-1"]);
    expect(t.notices()).toEqual([]);
  });

  it("clears a card's notice when it is tried again", async () => {
    const t = setup(card("A-1", "ready"));
    await t.board.run("demo", "A-1", BITE, async () => ({ kind: "refused", reason: "no" }));
    void t.board.run("demo", "A-1", BITE, never);
    expect(t.notices()).toEqual([]);
  });

  it("dismisses a project's notices", async () => {
    const t = setup(card("A-1", "ready"));
    await t.board.run("demo", "A-1", BITE, async () => ({ kind: "refused", reason: "no" }));
    t.board.dismiss("demo");
    expect(t.notices()).toEqual([]);
  });

  it("tells its subscribers about every change of state", async () => {
    const t = setup(card("A-1", "ready"));
    const seen = vi.fn();
    t.board.subscribe(seen);
    await t.board.run("demo", "A-1", BITE, async () => ({ kind: "refused", reason: "no" }));
    expect(seen).toHaveBeenCalledTimes(2);
  });
});

import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { newCard, report, setup, stopHeart } from "../../test/heart-setup";
import { type BreakerWaiting, cardWaiting, WAITING_MINUTES } from "./card-waiting";

afterEach(stopHeart);

const NOW = Date.parse("2026-12-12T12:00:00Z");
const ago = (minutes: number): number => NOW - minutes * 60_000;
const breaker: BreakerWaiting = {
  summary:
    "Diagnosis: src/a.test.ts > x fails on 2 cards (APP-1, APP-2) while main of web is green at abc1234",
  action: "Action: FIX-9 fixes the test; cards that cannot touch it start meanwhile",
  cards: ["APP-1", "APP-2"],
};
const input = (over: Partial<Parameters<typeof cardWaiting>[0]> = {}): Parameters<typeof cardWaiting>[0] => ({
  card: { id: "APP-1", status: "review" },
  now: NOW,
  progressAt: ago(WAITING_MINUTES + 5),
  wait: null,
  breaker: null,
  ...over,
});

describe("a card's waiting state", () => {
  it("names the failing test and the fixing card for a review card whose CI fails with other cards", () => {
    const w = cardWaiting(input({ breaker }));
    expect(w?.reason).toContain("fails on 2 cards");
    expect(w?.reason).not.toContain("Diagnosis:");
    expect(w?.fixedBy).toBe("FIX-9");
    expect(w?.since).toBe(new Date(ago(WAITING_MINUTES + 5)).toISOString());
  });

  it("names no fixing card when the diagnosis has none", () => {
    const w = cardWaiting(input({ breaker: { ...breaker, action: "Action: the head was woken to decide" } }));
    expect(w?.fixedBy).toBeUndefined();
  });

  it("has no waiting state for a card in progress that progressed recently", () => {
    expect(
      cardWaiting(input({ card: { id: "APP-1", status: "in_progress" }, progressAt: ago(2) })),
    ).toBeNull();
    expect(cardWaiting(input({ progressAt: ago(2), breaker }))).toBeNull();
  });

  it("has no waiting state for a card that is not in progress or review, or that another watcher owns", () => {
    expect(cardWaiting(input({ card: { id: "APP-1", status: "ready" } }))).toBeNull();
    expect(cardWaiting(input({ wait: "owned" }))).toBeNull();
  });

  it("says what a quiet card waits for", () => {
    expect(cardWaiting(input({ wait: "quota" }))?.reason).toContain("usage");
    expect(cardWaiting(input({ wait: null }))?.reason).toBe("no progress recorded");
  });

  it("names a CI infrastructure rerun with its count, at once and also while the card merges", () => {
    const infraRerun = {
      sha: "a".repeat(40),
      cause: "network",
      detail: "503",
      reruns: 2,
      max: 3,
      since: new Date(ago(1)).toISOString(),
    };
    for (const status of ["review", "in_progress", "merging"] as const) {
      const w = cardWaiting(
        input({ card: { id: "APP-1", status }, progressAt: ago(1), wait: "owned", infraRerun }),
      );
      expect(w).toEqual({
        reason: "CI failed on GitHub infrastructure, rerunning (2/3)",
        since: infraRerun.since,
      });
    }
    expect(cardWaiting(input({ wait: null, infraRerun }))?.reason).not.toBe("no progress recorded");
  });
});

describe("the board's waiting state", () => {
  it("carries the reason and the fixing card on a review card that stopped moving", async () => {
    const t = setup({ respond: () => report("done", { lessons: [] }) });
    const project = t.heart.projects.get("app");
    await t.backend.createCard(
      project,
      Card.parse({
        ...newCard("APP-1"),
        project: "app",
        status: "review",
        createdAt: "2026-12-01T00:00:00Z",
      }),
    );
    const started = new Date(t.heart.now().getTime() - 60 * 60_000).toISOString();
    t.heart.latestAttempts = () =>
      new Map([["APP-1", { n: 1, startedAt: started, open: true, reason: null }]]);
    t.heart.cardWait = () => null;
    t.heart.safety.breakers.diagnosis = () => ({
      kind: "same_test",
      summary: breaker.summary,
      action: breaker.action,
    });
    t.heart.safety.breakers.counted = () => ["APP-1", "APP-2"];
    const [card] = await t.heart.boardView(project);
    expect(card?.waiting).toMatchObject({ fixedBy: "FIX-9", since: started });
    t.heart.latestAttempts = () =>
      new Map([["APP-1", { n: 1, startedAt: t.heart.now().toISOString(), open: true, reason: null }]]);
    const [moving] = await t.heart.boardView(project);
    expect(moving?.waiting).toBeUndefined();
  });
});

import { Card, withCardPriority } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { newCard, report, setup, stopHeart } from "../../test/heart-setup";

afterEach(stopHeart);

async function withCards(cards: Array<Partial<Card> & { id: string }>) {
  const t = setup({ respond: () => report("done", { lessons: [] }) });
  const project = t.heart.projects.get("app");
  for (const [i, c] of cards.entries())
    await t.backend.createCard(
      project,
      Card.parse({
        ...newCard(c.id),
        writeScope: [`src/${c.id}/**`],
        project: "app",
        status: "ready",
        createdAt: `2026-12-0${i + 1}T00:00:00Z`,
        ...c,
      }),
    );
  return { t, project };
}

describe("the board's Ready order", () => {
  it("numbers the Ready cards as the queue `boros status` lists", async () => {
    const { t, project } = await withCards([
      { id: "APP-1", title: "low one" },
      { id: "APP-2", title: "critical one" },
      { id: "APP-3", title: "high one" },
    ]);
    for (const [id, level] of [
      ["APP-1", "low"],
      ["APP-2", "critical"],
      ["APP-3", "high"],
    ] as const) {
      const card = t.backend.cards.get(`app/${id}`);
      if (!card) throw new Error(`${id} is missing`);
      await t.backend.updateCard(project, withCardPriority(card, level));
    }
    const board = await t.heart.boardView(project);
    const byPosition = board
      .filter((c) => c.startQueue)
      .sort((a, b) => (a.startQueue?.position ?? 0) - (b.startQueue?.position ?? 0))
      .map((c) => c.id);
    expect(byPosition).toEqual(["APP-2", "APP-3", "APP-1"]);
    const status = await t.heart.command("app", "rattle");
    const listed = [...status.matchAll(/^ {2}(\d+)\. (APP-\d+) /gm)].map((m) => [Number(m[1]), m[2]]);
    expect(listed).toEqual(byPosition.map((id, i) => [i + 1, id]));
  });

  it("says why the Ready cards are not starting when every agent slot is taken", async () => {
    const { t, project } = await withCards([{ id: "APP-1" }]);
    await t.settings.update({ scheduler: { maxAgents: 1 } });
    t.heart.activeCount = () => 1;
    const [card] = await t.heart.boardView(project);
    expect(card?.startHold).toContain("every agent slot is taken");
  });

  it("says why the Ready cards are not starting when the eat is paused for usage", async () => {
    const { t, project } = await withCards([{ id: "APP-1" }]);
    t.heart.economy.setEat("app", "paused", "usage");
    const [card] = await t.heart.boardView(project);
    expect(card?.startHold).toContain("paused for usage");
  });

  it("gives no hold when nothing keeps the Ready cards from starting", async () => {
    const { project, t } = await withCards([{ id: "APP-1" }]);
    const [card] = await t.heart.boardView(project);
    expect(card?.startHold).toBeUndefined();
  });

  it("gives a card that ran its last attempt's error, and no note to one that never ran", async () => {
    const { t, project } = await withCards([{ id: "APP-1" }, { id: "APP-2" }]);
    for (const [i, reason] of ["first error", "second error"].entries())
      t.heart.d.db.run(
        "INSERT INTO card_attempts (project, card_id, started_at, ended_at, outcome, reason) VALUES ('app', 'APP-1', ?, ?, 'crash', ?)",
        `2026-12-01T0${i}:00:00Z`,
        `2026-12-01T0${i}:30:00Z`,
        reason,
      );
    const board = await t.heart.boardView(project);
    const of = (id: string) => board.find((c) => c.id === id);
    expect(of("APP-1")).toMatchObject({ attemptCount: 2, attemptNote: "second error" });
    expect(of("APP-2")?.attemptNote).toBeUndefined();
    expect(of("APP-2")?.attemptCount).toBeUndefined();
  });

  it("gives a running card the start of its open attempt", async () => {
    const { t, project } = await withCards([{ id: "APP-1", status: "in_progress" }]);
    t.heart.d.db.run(
      "INSERT INTO card_attempts (project, card_id, started_at) VALUES ('app', 'APP-1', '2026-12-01T00:00:00Z')",
    );
    const [card] = await t.heart.boardView(project);
    expect(card?.attemptStartedAt).toBe("2026-12-01T00:00:00Z");
  });
});

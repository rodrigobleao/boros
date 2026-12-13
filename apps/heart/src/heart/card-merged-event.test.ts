import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, newCard, report, setup, stopHeart } from "../../test/heart-setup";

afterEach(stopHeart);

describe("the card.merged event", () => {
  it("appends exactly one card.merged event with the pull request number when a card merges", async () => {
    const t = setup({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      writes: { "src/a.ts": "a\n" },
    });
    await t.backend.createCard(
      t.heart.projects.get("app"),
      Card.parse({ ...newCard("APP-1"), project: "app", createdAt: "2026-12-08T00:00:00Z", status: "ready" }),
    );
    await t.heart.command("app", "bite", "APP-1");
    await t.heart.idle();
    const pr = JSON.parse(t.db.kvGet("pr:app/APP-1") ?? "{}").number as number;
    expect(pr).toBeGreaterThan(0);
    const merged = t.heart.events.ofProject("app", 0, 1000).events.filter((e) => e.kind === "card.merged");
    expect(merged.map((e) => ({ card: e.card, data: e.data }))).toEqual([{ card: "APP-1", data: { pr } }]);
    // The same merge recorded again appends nothing more.
    t.heart.mergeOutcome("app", "APP-1");
    expect(
      t.heart.events.ofProject("app", 0, 1000).events.filter((e) => e.kind === "card.merged"),
    ).toHaveLength(1);
  });
});

import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { newCard, report, setup, stopHeart } from "../../test/heart-setup";

afterEach(stopHeart);

describe("the digest's idle Ready cards (boros#1553, ADR 0109)", () => {
  it("reports a Ready card a long-term backlog card holds once, naming that card and its lane", async () => {
    const t = setup({ respond: () => report("done", { lessons: [] }) });
    const project = t.heart.projects.get("app");
    const add = (id: string, extra: Partial<Card>) =>
      t.backend.createCard(
        project,
        Card.parse({
          ...newCard(id),
          project: "app",
          status: "ready",
          writeScope: [`src/${id}/**`],
          createdAt: "2026-12-01T00:00:00Z",
          ...extra,
        }),
      );
    await add("APP-1", { dependsOn: ["APP-3"] });
    await add("APP-2", { dependsOn: ["APP-4"] });
    await add("APP-3", { status: "backlog", backlog: "long-term" });
    await add("APP-4", { status: "backlog", backlog: "near-term", dependsOn: ["APP-3"] });
    await t.heart.cards(project);

    const { idle } = await t.heart.digestSources("app");
    const lines = idle.filter((l) => l.startsWith("APP-1"));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("APP-1 waits for APP-3, a long-term backlog card");
    expect(idle.filter((l) => l.startsWith("APP-2"))).toEqual([
      expect.stringContaining("APP-2 waits for APP-3, a long-term backlog card"),
    ]);
  });

  /** A heart whose project `app` holds these cards, Ready unless given. */
  async function board(cards: Array<Partial<Card> & { id: string }>) {
    const t = setup({ respond: () => report("done", { lessons: [] }) });
    const project = t.heart.projects.get("app");
    for (const c of cards)
      await t.backend.createCard(
        project,
        Card.parse({
          ...newCard(c.id),
          project: "app",
          status: "ready",
          writeScope: [`src/${c.id}/**`],
          createdAt: "2026-12-01T00:00:00Z",
          ...c,
        }),
      );
    await t.heart.cards(project);
    return { ...t, project };
  }

  it("still names the long-term card after the tick promoted the near-term card between them", async () => {
    const t = await board([
      { id: "APP-1", dependsOn: ["APP-2"] },
      { id: "APP-2", status: "backlog", backlog: "near-term", dependsOn: ["APP-3"] },
      { id: "APP-3", status: "backlog", backlog: "long-term" },
    ]);
    t.settings.update({ scheduler: { wavePromoteAt: 0 } });
    t.heart.economy.setEat("app", "eating", null);
    await t.heart.tick();
    expect(t.backend.cards.get("app/APP-2")?.status).toBe("ready");
    expect(t.backend.cards.get("app/APP-3")?.status).toBe("backlog");

    const cards = await t.heart.cards(t.project);
    const { idle } = await t.heart.digestSources("app");
    for (const id of ["APP-1", "APP-2"])
      expect(idle.filter((l) => l.startsWith(id))).toEqual([
        expect.stringContaining(`${id} waits for APP-3, a long-term backlog card`),
      ]);
    // Neither keeps the eat, nor counts as idle work.
    expect(t.heart.heldUntil("app", cards)).toBeNull();
    expect(t.heart.economy.eatState("app").state).not.toBe("eating");
  });

  it("names the long-term card in the one line of a Ready card that also consumes an unproduced contract", async () => {
    const t = await board([
      { id: "APP-1", dependsOn: ["APP-2"], consumes: ["api"] },
      { id: "APP-2", status: "backlog", backlog: "long-term" },
    ]);
    const { idle } = await t.heart.digestSources("app");
    const lines = idle.filter((l) => l.startsWith("APP-1"));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("APP-1 is skipped:");
    expect(lines[0]).toContain("api");
    expect(lines[0]).toContain("APP-1 waits for APP-2, a long-term backlog card");
  });
});

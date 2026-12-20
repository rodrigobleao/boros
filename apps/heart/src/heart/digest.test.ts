import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { newCard, report, setup, stopHeart } from "../../test/heart-setup";

afterEach(stopHeart);

describe("the digest's idle Ready cards (boros#1553, ADR 0108)", () => {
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
});

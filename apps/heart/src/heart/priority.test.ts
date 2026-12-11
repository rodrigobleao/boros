import { join } from "node:path";
import { Card, QueueEntry, withCardPriority } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { newCard, setup, stopHeart } from "../../test/heart-setup";
import { createApp } from "../server/app";

afterEach(stopHeart);

/** A heart whose project `app` holds these Ready cards (and any other status given). */
async function seeded(cards: Array<Partial<Card> & { id: string }>) {
  const t = setup({});
  const project = t.heart.projects.get("app");
  for (const [i, c] of cards.entries())
    await t.backend.createCard(
      project,
      // priorityCritical defaults to false, which would read as "not critical": set both as new code does.
      withCardPriority(
        Card.parse({
          ...newCard(c.id),
          writeScope: [`src/${c.id}/**`],
          project: "app",
          status: "ready",
          createdAt: `2026-12-0${i + 1}T00:00:00Z`,
          ...c,
        }),
        c.priority ?? "normal",
      ),
    );
  return t;
}

describe("the card queue", () => {
  it("GET /api/projects/:slug/queue returns ready, unblocked cards in selection order", async () => {
    const t = await seeded([
      { id: "APP-1" },
      { id: "APP-2", status: "backlog", backlog: "near-term", dependsOn: ["APP-1"] },
      { id: "APP-3", priority: "critical", rank: 2 },
      { id: "APP-4", priority: "low", dependsOn: ["APP-2"] },
      { id: "APP-5", priority: "high" },
      { id: "APP-6", status: "done" },
    ]);
    const { app } = createApp({
      heart: t.heart,
      settings: t.settings,
      passkeys: {} as never,
      uiDist: join(t.root, "no-ui"),
      settingsRepo: t.paths.settingsRepo,
      authDisabled: true,
    });
    const r = await app.request("/api/projects/app/queue");
    expect(r.status).toBe(200);
    const body = QueueEntry.array().parse(await r.json());
    expect(body).toEqual([
      { card: "APP-3", position: 1, priority: "critical", rank: 2, reason: "critical · rank 2" },
      { card: "APP-5", position: 2, priority: "high", rank: null, reason: "high" },
      { card: "APP-1", position: 3, priority: "normal", rank: null, reason: "normal · unblocks 2 cards" },
    ]);
  });

  it("rattle lists the next five cards of the queue with position, id, title and reason", async () => {
    const t = await seeded(
      Array.from({ length: 6 }, (_, i) => ({ id: `APP-${i + 1}`, priority: "high" as const, rank: 6 - i })),
    );
    const rattle = await t.heart.command("app", "rattle");
    expect(rattle).toContain(
      [
        "- next in the queue (1 more):",
        "  1. APP-6 Card APP-6 (high · rank 1)",
        "  2. APP-5 Card APP-5 (high · rank 2)",
        "  3. APP-4 Card APP-4 (high · rank 3)",
        "  4. APP-3 Card APP-3 (high · rank 4)",
        "  5. APP-2 Card APP-2 (high · rank 5)",
      ].join("\n"),
    );
    expect(rattle).not.toContain("APP-1 Card APP-1");
  });
});

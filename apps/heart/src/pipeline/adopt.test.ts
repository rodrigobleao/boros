import { join } from "node:path";
import type { Card, Project, Settings } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { MemoryBackend } from "../core/backend";
import { CardIds } from "../db/card-ids";
import { Db } from "../db/database";
import { AdoptService } from "./adopt";

const preyDir = join(import.meta.dirname, "../../test/fixtures/prey");

/** The configured default card budget the test hands to the service (`cards.defaultTokenBudget`). */
const DEFAULT_CARD_BUDGET = 300_000;

describe("the adopt card's budget", () => {
  it("drafts the adopt card with the configured default card budget, not 1", async () => {
    const db = new Db(":memory:");
    const backend = new MemoryBackend();
    const drafted: Card[] = [];
    // The draft is all this test reads: the backend refuses it, so no git work follows.
    Object.assign(backend, {
      createCard: async (_project: Project, card: Card): Promise<Card> => {
        drafted.push(card);
        throw new Error("drafted only");
      },
    });
    const project = {
      slug: "app",
      name: "App",
      repos: [{ name: "web", path: tempDir("adopt-repo") }],
    } as never;
    const service = new AdoptService({
      cardIds: new CardIds(db),
      db,
      backend,
      runner: {} as never,
      worktreesDir: tempDir("adopt-wt"),
      preyDir,
      cards: async () => [],
      setCardStatus: async () => {},
      notify: () => {},
      mergeLock: (fn) => fn(),
      recordMerge: () => {},
      merged: () => {},
      now: () => new Date("2026-12-20T00:00:00Z"),
      scope: () => ({ projects: {} }) as unknown as Settings["scope"],
      defaultTokenBudget: () => DEFAULT_CARD_BUDGET,
    });
    await expect(service.adopt(project, undefined, ["systematic-debugging@1.0.0"])).rejects.toThrow(
      "drafted only",
    );
    expect(drafted).toHaveLength(1);
    expect(drafted[0]?.tokenBudget).toBe(DEFAULT_CARD_BUDGET);
  });
});

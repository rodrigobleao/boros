import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Card, CreateSpecHeadAction, Project, Settings } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { MemoryBackend } from "../core/backend";
import { CardIds } from "../db/card-ids";
import { Db } from "../db/database";
import { SpecDocsService } from "./spec-docs";

/** The configured default card budget the test hands to the service (`cards.defaultTokenBudget`). */
const DEFAULT_CARD_BUDGET = 300_000;

const ACTION = {
  action: "create_spec",
  version: "v0.5",
  specs: [
    {
      name: "photo-albums",
      title: "Photo albums",
      input: "Let people group photos into albums",
      stories: [
        {
          title: "Create an album",
          priority: 1,
          description: "A person groups their photos into a named album.",
          scenarios: [
            'Given a signed-in person, When they create an album named "Trip", Then "Trip" is listed',
          ],
        },
      ],
      requirements: ["System MUST let people create albums"],
      plan: { summary: "Albums over the existing photo store." },
      phases: [
        {
          kind: "story",
          story: 1,
          tasks: [{ description: "Create the Album model in src/albums/album.ts" }],
        },
      ],
    },
  ],
} as unknown as CreateSpecHeadAction;

function repo(): string {
  const dir = tempDir("spec-docs-repo");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@t");
  git("config", "user.name", "t");
  writeFileSync(join(dir, "README.md"), "# app\n");
  git("add", ".");
  git("commit", "-q", "-m", "seed");
  return dir;
}

describe("the SPEC docs card's budget", () => {
  it("drafts the SPEC docs card with the configured default card budget, not 1", async () => {
    const db = new Db(":memory:");
    const backend = new MemoryBackend();
    const drafted: Card[] = [];
    // The draft is all this test reads: the backend refuses it, so no phase card or pull request follows.
    Object.assign(backend, {
      createCard: async (_project: Project, card: Card): Promise<Card> => {
        drafted.push(card);
        throw new Error("drafted only");
      },
    });
    const project = { slug: "app", name: "App", repos: [{ name: "web", path: repo() }] } as never;
    const service = new SpecDocsService({
      cardIds: new CardIds(db),
      db,
      backend,
      runner: {} as never,
      worktreesDir: tempDir("spec-docs-wt"),
      cards: async () => [],
      setCardStatus: async () => {},
      notify: () => {},
      mergeLock: (fn) => fn(),
      merged: () => {},
      now: () => new Date("2026-12-20T00:00:00Z"),
      scope: () => ({ projects: {} }) as unknown as Settings["scope"],
      defaultTokenBudget: () => DEFAULT_CARD_BUDGET,
      problem: () => {},
    });
    await expect(service.create(project, ACTION)).rejects.toThrow("drafted only");
    expect(drafted).toHaveLength(1);
    expect(drafted[0]?.title).toBe(`Write the spec ${"specs/001-photo-albums"}`);
    expect(drafted[0]?.tokenBudget).toBe(DEFAULT_CARD_BUDGET);
  });
});

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Card, Project } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { Db } from "../db/database";
import type { CardRunner } from "../pipeline/runner";
import type { SessionManager } from "../sessions/manager";
import { StatusBoard } from "./board";

const card = (id: string, extra: Partial<Card> = {}): Card => ({
  id,
  title: id,
  project: "app",
  repo: "web",
  type: "feat",
  risk: "low",
  status: "ready",
  version: "v1",
  priorityCritical: false,
  skills: [],
  dependsOn: [],
  consumes: [],
  produces: [],
  references: [],
  writeScope: [`src/${id}/**`],
  tokenBudget: 1000,
  acceptance: ["works"],
  createdAt: "2026-12-01T00:00:00Z",
  ...extra,
});

const project = { slug: "app", name: "App" } as Project;

function cardsFile(cards: Card[]): Promise<string> {
  const root = tempDir("board");
  const db = new Db(":memory:");
  for (const c of cards)
    db.run(
      "INSERT INTO cards (project, id, status, risk, json, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      c.project,
      c.id,
      c.status,
      c.risk,
      JSON.stringify(c),
      c.createdAt,
    );
  const board = new StatusBoard({
    db,
    sessions: { messages: () => [], tokens: () => 0 } as unknown as SessionManager,
    runner: { fangOf: () => null, question: () => null } as unknown as CardRunner,
    statusDir: join(root, "status"),
    worktreesDir: join(root, "worktrees"),
    now: () => new Date("2026-12-09T00:00:00Z"),
  });
  return board.write(project).then(() => readFileSync(join(board.dir("app"), "cards.md"), "utf8"));
}

describe("critical priority in the status file", () => {
  it("is shown the same way for every card type, in and out of the backlog", async () => {
    const file = await cardsFile([
      card("APP-1", { priorityCritical: true }),
      card("APP-2", { type: "fix", priorityCritical: true, status: "in_progress" }),
      card("APP-3", { type: "chore", status: "backlog", backlog: "near-term", priorityCritical: true }),
    ]);
    expect(file).toContain("## APP-1 APP-1\n- status: ready · priority: critical");
    expect(file).toContain("## APP-2 APP-2\n- status: in_progress · priority: critical");
    expect(file).toContain("## APP-3 APP-3\n- status: backlog · lane: near-term · priority: critical");
  });

  it("is not shown for a card that is not critical", async () => {
    const file = await cardsFile([card("APP-1", { type: "fix" })]);
    expect(file).toContain("- status: ready\n");
    expect(file).not.toContain("priority: critical");
  });
});

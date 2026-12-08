import { describe, expect, it } from "vitest";
import { MemoryBackend } from "../core/backend";
import { Db } from "../db/database";
import { DecisionLedger } from "./ledger";
import { DecisionService, type DecisionServiceDeps, type ResearchAsk } from "./service";

const ask: ResearchAsk = {
  project: { slug: "app" } as ResearchAsk["project"],
  card: null,
  risk: "low",
  worktree: "/repo",
  readDirs: [],
  brief: "",
  report: {
    status: "research_request",
    summary: "Which database?",
    options: ["sqlite", "postgres"],
    recommendation: "sqlite",
    decisions: [],
    lessons: [],
    findings: [],
  },
};

describe("an abandoned research", () => {
  it("records no decision when ending its session throws", async () => {
    const ledger = new DecisionLedger(new Db(":memory:"));
    const service = new DecisionService({
      ledger,
      sessions: {
        start: () => ({ id: "research-1" }) as ReturnType<DecisionServiceDeps["sessions"]["start"]>,
        send: async () => ({ text: "", isError: true, costUsd: 0, tokens: 0 }),
        end: () => {
          throw new Error("its card was cancelled");
        },
      },
      instructions: { research: () => "" },
      backend: new MemoryBackend(),
      project: () => ask.project,
      publish: () => {},
      warn: () => {},
      defaultTokenBudget: () => 1,
    });
    await expect(service.research(ask)).rejects.toThrow("its card was cancelled");
    expect(ledger.list("app")).toEqual([]);
  });
});

import { describe, expect, it } from "vitest";
import { MemoryBackend } from "../core/backend";
import { Db } from "../db/database";
import type { TurnResult } from "../sessions/manager";
import { DecisionLedger } from "./ledger";
import {
  DecisionService,
  type DecisionServiceDeps,
  RESEARCH_QUOTA_RETRY_MS,
  type ResearchAsk,
} from "./service";

const NOW = new Date("2026-01-01T12:00:00.000Z");

const answered: TurnResult = {
  text: '```boros-decision\n{"question":"Which database?","options":["sqlite","postgres"],"choice":"postgres","rationale":"concurrent writers","sources":[],"confidence":"high","reversalCost":"medium","door":"two-way"}\n```',
  isError: false,
  costUsd: 0,
  tokens: 10,
};

const refused = (resetsAt: string | null): TurnResult => ({
  text: "Quota exhausted.",
  isError: true,
  costUsd: 0,
  tokens: 0,
  quota: { window: "session", resetsAt },
});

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

/** A service whose research session gives these turns in order. */
function setup(turns: TurnResult[]) {
  const sent: string[] = [];
  const waits: number[] = [];
  const ledger = new DecisionLedger(new Db(":memory:"));
  const service = new DecisionService({
    ledger,
    sessions: {
      start: () => ({ id: "research-1" }) as ReturnType<DecisionServiceDeps["sessions"]["start"]>,
      send: async (_id, text) => {
        sent.push(text);
        const turn = turns.shift();
        if (!turn) throw new Error("no more turns");
        return turn;
      },
      end: () => {},
    },
    instructions: { research: () => "" },
    backend: new MemoryBackend(),
    project: () => ask.project,
    publish: () => {},
    warn: () => {},
    defaultTokenBudget: () => 1,
    wait: async (ms) => {
      // Nothing may be decided while the research waits.
      expect(ledger.list("app")).toEqual([]);
      waits.push(ms);
    },
    now: () => NOW,
  });
  return { service, sent, waits };
}

describe("a research refused for quota", () => {
  it("waits and sends the question again instead of taking the recommendation", async () => {
    const { service, sent, waits } = setup([refused(null), refused(null), answered]);
    const { decision } = await service.research(ask);
    expect(decision).toMatchObject({ choice: "postgres", confidence: "high" });
    expect(sent).toEqual([sent[0], sent[0], sent[0]]);
    expect(waits).toEqual([RESEARCH_QUOTA_RETRY_MS, RESEARCH_QUOTA_RETRY_MS]);
  });

  it("tries again just after a window that resets before the next retry", async () => {
    const { service, waits } = setup([refused("2026-01-01T12:02:00.000Z"), answered]);
    await service.research(ask);
    expect(waits).toEqual([3 * 60_000]);
  });

  it("keeps the retry interval when the window resets later", async () => {
    const { service, waits } = setup([refused("2026-01-01T17:00:00.000Z"), answered]);
    await service.research(ask);
    expect(waits).toEqual([RESEARCH_QUOTA_RETRY_MS]);
  });

  it("also waits when the request to finish is refused", async () => {
    const unfinished = { ...answered, text: "Still reading." };
    const { service, sent } = setup([unfinished, refused(null), answered]);
    const { decision } = await service.research(ask);
    expect(decision.choice).toBe("postgres");
    expect(sent[2]).toBe(sent[1]);
  });
});

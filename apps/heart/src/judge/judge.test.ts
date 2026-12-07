import type { Card, Project } from "@boros/shared";
import { describe, expect, it } from "vitest";
import type { TurnResult } from "../sessions/manager";
import { Judge, type JudgeAsk, type JudgeDeps } from "./judge";

const NOW = new Date("2026-01-01T12:00:00.000Z");
const RETRY_MS = 15 * 60_000;

const answered: TurnResult = {
  text: '```boros-judgement\n{"answers":[{"id":"q","verdict":"decide","choice":"sqlite","rationale":"one writer","confidence":"high","reversalCost":"low","door":"two-way"}]}\n```',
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

const card = {
  id: "APP-1",
  title: "Store data",
  type: "feat",
  risk: "low",
  repo: "app",
  acceptance: [],
  writeScope: [],
} as unknown as Card;

const ask: JudgeAsk = {
  project: { slug: "app", repos: [{ name: "app", path: "/repo" }] } as unknown as Project,
  card,
  risk: "low",
  questions: [{ id: "q", text: "Which database?", options: ["sqlite", "postgres"] }],
};

/** A judge whose session gives these turns in order. */
function setup(turns: TurnResult[]) {
  const sent: string[] = [];
  const waits: number[] = [];
  const judge = new Judge({
    sessions: {
      start: () => ({ id: "judge-1" }) as ReturnType<JudgeDeps["sessions"]["start"]>,
      send: async (_id, text) => {
        sent.push(text);
        const turn = turns.shift();
        if (!turn) throw new Error("no more turns");
        return turn;
      },
      end: () => {},
    },
    instructions: { judge: () => "" },
    ledger: { preferences: () => [] },
    projectFacts: () => "",
    warn: () => {},
    wait: async (ms) => {
      waits.push(ms);
    },
    now: () => NOW,
  });
  return { judge, sent, waits };
}

describe("a judge refused for quota on a card's question", () => {
  it("waits and asks again instead of sending the question to research", async () => {
    const { judge, sent, waits } = setup([refused(null), refused(null), answered]);
    const [verdict] = await judge.judge(ask);
    expect(verdict).toMatchObject({ verdict: "decide", choice: "sqlite" });
    expect(sent).toEqual([sent[0], sent[0], sent[0]]);
    expect(waits).toEqual([RETRY_MS, RETRY_MS]);
  });

  it("tries again just after a window that resets before the next retry", async () => {
    const { judge, waits } = setup([refused("2026-01-01T12:02:00.000Z"), answered]);
    await judge.judge(ask);
    expect(waits).toEqual([3 * 60_000]);
  });

  it("keeps the retry interval when the window resets later", async () => {
    const { judge, waits } = setup([refused("2026-01-01T17:00:00.000Z"), answered]);
    await judge.judge(ask);
    expect(waits).toEqual([RETRY_MS]);
  });

  it("also waits when the request to finish is refused", async () => {
    const unfinished = { ...answered, text: "Still reading." };
    const { judge, sent } = setup([unfinished, refused(null), answered]);
    const [verdict] = await judge.judge(ask);
    expect(verdict).toMatchObject({ verdict: "decide" });
    expect(sent[2]).toBe(sent[1]);
  });
});

describe("a judge refused for quota on a head's interview", () => {
  it("returns without waiting, so the heart pauses the interview", async () => {
    const { judge, sent, waits } = setup([refused(null)]);
    const [verdict] = await judge.judge({ ...ask, card: null, risk: null });
    expect(verdict).toMatchObject({ verdict: "research" });
    expect(sent).toHaveLength(1);
    expect(waits).toEqual([]);
  });
});

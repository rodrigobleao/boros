import type { Decision } from "@boros/shared";
import { describe, expect, it, vi } from "vitest";
import { decisionCards, decisionRows, decisionsPath, swapDecision, swapTargets } from "./decisions";

const decision = (extra: Partial<Decision> = {}): Decision => ({
  id: "D-1",
  project: "app",
  card: "APP-1",
  kind: "database",
  question: "Which database?",
  options: ["sqlite", "postgres"],
  choice: "postgres",
  rationale: "it scales",
  sources: [],
  confidence: "medium",
  reversalCost: "high",
  door: "two-way",
  status: "provisional",
  origin: "research",
  supersedes: null,
  supersededBy: null,
  swapCard: null,
  createdAt: "2026-12-05T10:00:00.000Z",
  ...extra,
});

function fakes({ confirmed = true, answer = null as string | null } = {}) {
  return {
    confirm: vi.fn((_q: string) => confirmed),
    prompt: vi.fn((_q: string) => answer),
    request: vi.fn(async (_m: string, _p: string, _b?: unknown): Promise<unknown> => ({})),
  };
}

describe("listing decisions", () => {
  it("lists a project's decisions or one card's", () => {
    expect(decisionsPath("app")).toBe("/api/projects/app/decisions");
    expect(decisionsPath("app", "APP-1")).toBe("/api/projects/app/decisions?card=APP-1");
  });

  it("shows newest first, and a superseded decision as swapped with nothing left to do", () => {
    const rows = decisionRows([
      decision({ supersededBy: "D-2" }),
      decision({ id: "D-2", choice: "sqlite", status: "accepted", supersedes: "D-1" }),
    ]);
    expect(rows.map((r) => [r.decision.id, r.state, r.canAccept, r.canSwap])).toEqual([
      ["D-2", "accepted", false, true],
      ["D-1", "swapped", false, false],
    ]);
  });

  it("keeps one card's decisions when a card is chosen", () => {
    const all = [decision(), decision({ id: "D-2", card: "APP-2" })];
    expect(decisionRows(all, "APP-2").map((r) => r.decision.id)).toEqual(["D-2"]);
    expect(decisionCards(all)).toEqual(["APP-1", "APP-2"]);
  });
});

describe("swapping a decision", () => {
  it("offers every option but the chosen one", () => {
    expect(swapTargets(decision({ options: ["a", "b", "c"], choice: "b" }))).toEqual(["a", "c"]);
  });

  it("only asks to confirm when there is one other option", async () => {
    const deps = fakes();
    await expect(swapDecision(decision(), deps)).resolves.toBe(true);
    expect(deps.confirm.mock.calls[0]?.[0]).toContain('"sqlite"');
    expect(deps.request.mock.calls).toEqual([["POST", "/api/decisions/D-1/swap", {}]]);
  });

  it("asks which option when there are several, and sends it", async () => {
    const deps = fakes({ answer: " c " });
    await swapDecision(decision({ options: ["a", "b", "c"], choice: "b" }), deps);
    expect(deps.request.mock.calls).toEqual([["POST", "/api/decisions/D-1/swap", { option: "c" }]]);
  });

  it("sends nothing when the user cancels", async () => {
    const deps = fakes({ confirmed: false });
    await expect(swapDecision(decision(), deps)).resolves.toBe(false);
    const asked = fakes({ answer: null });
    await expect(swapDecision(decision({ options: ["x"], choice: "x" }), asked)).resolves.toBe(false);
    expect(deps.request).not.toHaveBeenCalled();
    expect(asked.request).not.toHaveBeenCalled();
  });
});

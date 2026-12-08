import type { Decision, DigestItem } from "@boros/shared";
import { describe, expect, it, vi } from "vitest";
import {
  decisionCards,
  decisionGroups,
  decisionRows,
  decisionsApiPath,
  decisionsPath,
  swapDecision,
  swapTargets,
} from "./decisions";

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

const item = (id: number, ref: string, extra: Partial<DigestItem> = {}): DigestItem => ({
  id,
  project: "app",
  kind: "decision",
  ref,
  card: "APP-1",
  title: "Which database?",
  detail: "sqlite",
  at: "2026-12-05T10:00:00.000Z",
  verbs: ["accept", "swap"],
  swapOptions: [],
  ...extra,
});

const ids = (entries: ReturnType<typeof decisionGroups>["important"]) => entries.map((e) => e.id);

function fakes({ confirmed = true, answer = null as string | null } = {}) {
  return {
    confirm: vi.fn((_q: string) => confirmed),
    prompt: vi.fn((_q: string) => answer),
    request: vi.fn(async (_m: string, _p: string, _b?: unknown): Promise<unknown> => ({})),
  };
}

describe("listing decisions", () => {
  it("lists a project's decisions or one card's", () => {
    expect(decisionsApiPath("app")).toBe("/api/projects/app/decisions");
    expect(decisionsApiPath("app", "APP-1")).toBe("/api/projects/app/decisions?card=APP-1");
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

describe("the Digest's Decisions section", () => {
  it("is where links to a project's decisions lead", () => {
    expect(decisionsPath("app")).toEqual({
      to: "/p/$project/digest",
      params: { project: "app" },
      hash: "decisions",
    });
  });

  it("puts one-way doors and low confidence first, each group newest first", () => {
    const groups = decisionGroups(
      [
        decision({ id: "D-1", door: "one-way" }),
        decision({ id: "D-2" }),
        decision({ id: "D-3", confidence: "low" }),
        decision({ id: "D-4", status: "accepted" }),
      ],
      [],
    );
    expect(ids(groups.important)).toEqual(["D-3", "D-1"]);
    expect(ids(groups.other)).toEqual(["D-4", "D-2"]);
  });

  it("lists a decision once, carrying the digest item that waits for its audit", () => {
    const waiting = item(7, "D-1");
    const groups = decisionGroups([decision({ id: "D-1" }), decision({ id: "D-2" })], [waiting]);
    expect(ids(groups.other)).toEqual(["D-2", "D-1"]);
    expect(groups.other.map((e) => e.item)).toEqual([null, waiting]);
    expect(groups.important).toEqual([]);
  });

  it("keeps a swapped decision out of the important ones", () => {
    const groups = decisionGroups([decision({ door: "one-way", supersededBy: "D-2" })], []);
    expect(ids(groups.other)).toEqual(["D-1"]);
  });

  it("counts a digest item whose record is not loaded as important", () => {
    const groups = decisionGroups([], [item(7, "D-9")]);
    expect(groups.important).toEqual([{ id: "D-9", row: null, item: item(7, "D-9") }]);
  });

  it("ignores digest items that are not decisions", () => {
    const groups = decisionGroups([], [item(7, "APP-3", { kind: "failure" })]);
    expect(groups).toEqual({ important: [], other: [] });
  });

  it("keeps one card's decisions when a card is chosen", () => {
    const groups = decisionGroups(
      [decision(), decision({ id: "D-2", card: "APP-2" })],
      [item(7, "D-9"), item(8, "D-8", { card: "APP-2" })],
      "APP-2",
    );
    expect(ids(groups.important)).toEqual(["D-8"]);
    expect(ids(groups.other)).toEqual(["D-2"]);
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

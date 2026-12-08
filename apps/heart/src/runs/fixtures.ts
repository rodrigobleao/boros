import type { Card, Decision, DigestItem } from "@boros/shared";
import type { RunFacts } from "./summary";

/** Test fixtures of an eat and a lick all over the project `app`, started at 10:00 and ended at 12:00. */
export const START = "2026-12-08T10:00:00.000Z";
export const END = "2026-12-08T12:00:00.000Z";
const DURING = "2026-12-08T11:00:00.000Z";
const BEFORE = "2026-12-01T00:00:00.000Z";

export function card(id: string, status: Card["status"], extra: Partial<Card> = {}): Card {
  return {
    id,
    title: `Card ${id}`,
    project: "app",
    repo: "app",
    type: "feat",
    risk: "low",
    status,
    version: "v1",
    priorityCritical: false,
    skills: [],
    dependsOn: [],
    consumes: [],
    produces: [],
    writeScope: ["src/**"],
    tokenBudget: 100_000,
    acceptance: ["works"],
    createdAt: BEFORE,
    references: [],
    ...extra,
  };
}

export function decision(id: string, extra: Partial<Decision> = {}): Decision {
  return {
    id,
    project: "app",
    card: "APP-2",
    kind: "database",
    question: "Which database?",
    options: ["sqlite", "postgres"],
    choice: "sqlite",
    rationale: "small",
    sources: [],
    confidence: "medium",
    reversalCost: "low",
    door: "two-way",
    status: "provisional",
    origin: "research",
    supersedes: null,
    supersededBy: null,
    swapCard: null,
    createdAt: DURING,
    ...extra,
  };
}

export function digestItem(id: number, kind: DigestItem["kind"], ref: string): DigestItem {
  return {
    id,
    project: "app",
    kind,
    ref,
    card: ref.startsWith("D-") ? "APP-2" : ref,
    title: ref,
    detail: "",
    at: DURING,
    verbs: kind === "decision" ? ["accept", "swap"] : [],
    swapOptions: [],
  };
}

/** After an eat: APP-1 merged, APP-2 blocked (a FIX card was created for it), APP-3 waits for the user. */
export function eatFacts(): RunFacts {
  return {
    cards: [
      card("APP-1", "done"),
      card("APP-2", "blocked"),
      card("APP-3", "needs_decision"),
      card("APP-4", "blocked"), // blocked before the eat and did not run: not this eat's
      card("APP-5", "ready"),
      card("APP-6", "backlog", { backlog: "near-term" }),
      card("FIX-1", "ready", { type: "fix", createdAt: DURING, description: "Found while running APP-2" }),
      card("APP-7", "backlog", { createdAt: DURING, title: "Split the parser" }),
    ],
    decisions: [
      decision("D-1"),
      decision("D-2", { createdAt: BEFORE }),
      decision("D-3", { status: "accepted" }),
      decision("D-4", { supersededBy: "D-5" }),
    ],
    merged: [{ card: "APP-1", title: "Card APP-1" }],
    ran: ["APP-1", "APP-2", "APP-3"],
    why: { "APP-2": "tests fail on CI", "APP-3": "Which cache?", "APP-4": "old" },
    tokens: { input: 1000, output: 500, cacheRead: 20_000, cacheWrite: 300, total: 21_800, costUsd: 1.5 },
    idle: ["APP-5 waits for APP-2"],
  };
}

/** After a lick all over APP-10..APP-14: promoted, cancelled, left in the backlog, gave up, and deleted. */
export function lickFacts(): RunFacts {
  return {
    cards: [
      card("APP-10", "ready"),
      card("APP-11", "cancelled"),
      card("APP-12", "backlog"),
      card("APP-13", "backlog"),
      card("APP-15", "ready", { createdAt: DURING, title: "Split of APP-10" }),
    ],
    decisions: [
      decision("D-6", { origin: "judge", card: "APP-10" }),
      decision("D-7", { origin: "research" }),
    ],
    merged: [],
    ran: [],
    why: {},
    tokens: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, total: 15, costUsd: null },
    idle: [],
  };
}

export const LICK_CARDS = ["APP-10", "APP-11", "APP-12", "APP-13", "APP-14"].map((id) => ({
  card: id,
  title: `Card ${id}`,
}));

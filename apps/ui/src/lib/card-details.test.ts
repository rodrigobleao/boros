import type { Card, CardCost, CardDetails, ServerMessage } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { cardActions, cardSections, changesCardDetails, isOutsideTap, liveFields } from "./card-details";

const card = (extra: Partial<Card> = {}): Card => ({
  id: "APP-1",
  title: "Password reset",
  project: "app",
  repo: "web",
  type: "feat",
  risk: "high",
  version: "v1",
  status: "ready",
  priorityCritical: false,
  skills: ["implement-card"],
  dependsOn: ["APP-0"],
  consumes: ["POST /api/mail"],
  produces: ["POST /api/reset"],
  writeScope: ["src/**"],
  tokenBudget: 300_000,
  acceptance: ["it works", "it is tested"],
  description: "Let users reset it.",
  createdAt: "2026-01-01T00:00:00.000Z",
  references: [{ github: "me/other", sha: "abcdef1234567", paths: ["src/reset.ts"] }],
  issue: { number: 12, url: "https://github.com/me/app/issues/12" },
  ...extra,
});

const bare = () =>
  card({
    status: "backlog",
    skills: [],
    dependsOn: [],
    consumes: [],
    produces: [],
    writeScope: [],
    acceptance: [],
    description: undefined,
    references: [],
    issue: undefined,
  });

const field = (c: Card, label: string) =>
  cardSections(c)
    .flatMap((s) => s.fields)
    .find((f) => f.label === label);

const live = (extra: Partial<CardDetails> = {}): CardDetails => ({
  card: card(),
  fang: "s1",
  question: null,
  error: null,
  tokens: 12_500,
  report: null,
  changedFiles: null,
  ...extra,
});

const liveValue = (d: CardDetails, label: string, cost?: CardCost) =>
  liveFields(d, cost).find((f) => f.label === label)?.values;

describe("a card's fields", () => {
  it("shows every field of the card", () => {
    const values = Object.fromEntries(
      cardSections(card())
        .flatMap((s) => s.fields)
        .map((f) => [f.label, f.values]),
    );
    expect(values).toEqual({
      ID: ["APP-1"],
      Title: ["Password reset"],
      Type: ["feat"],
      Repository: ["web"],
      Risk: ["high"],
      Version: ["v1"],
      Priority: ["normal"],
      Status: ["Ready"],
      Lane: ["none"],
      Description: ["Let users reset it."],
      "Depends on": ["APP-0"],
      Consumes: ["POST /api/mail"],
      Produces: ["POST /api/reset"],
      Skills: ["implement-card"],
      "Write scope": ["src/**"],
      Acceptance: ["it works", "it is tested"],
      References: ["me/other@abcdef1: src/reset.ts"],
      Issue: ["#12"],
    });
  });

  it("shows critical priority the same way for every card type", () => {
    for (const type of ["feat", "fix", "chore"] as const)
      expect(field(card({ type, priorityCritical: true }), "Priority")?.values).toEqual(["critical"]);
  });

  it("shows the priority level and rank", () => {
    expect(field(card({ priority: "high", rank: 2 }), "Priority")?.values).toEqual(["high · rank 2"]);
    expect(field(card({ priority: "low", rank: null }), "Priority")?.values).toEqual(["low"]);
  });

  it("marks the Risk field so the modal shows it as a chip", () => {
    expect(field(card({ risk: "medium" }), "Risk")?.risk).toBe("medium");
  });

  it("links the issue", () => {
    expect(field(card(), "Issue")?.href).toBe("https://github.com/me/app/issues/12");
  });

  it("says a backlog card's missing write scope and acceptance are not defined yet", () => {
    expect(field(bare(), "Write scope")?.values).toEqual(["not defined yet"]);
    expect(field(bare(), "Acceptance")?.values).toEqual(["not defined yet"]);
  });

  it("says none for other empty fields", () => {
    for (const label of [
      "Description",
      "Depends on",
      "Consumes",
      "Produces",
      "Skills",
      "References",
      "Issue",
    ])
      expect(field(bare(), label)?.values).toEqual(["none"]);
  });

  it("shows a backlog card's lane, near-term unless set", () => {
    expect(field(bare(), "Lane")?.values).toEqual(["Near-term"]);
    expect(field(card({ status: "backlog", backlog: "long-term" }), "Lane")?.values).toEqual(["Long-term"]);
  });
});

describe("a card's live state", () => {
  it("says not started for a card without a fang", () => {
    const fields = liveFields(live({ fang: null, tokens: null }));
    expect(fields).toEqual([
      { label: "Fang", values: ["not started"] },
      { label: "Cost", values: ["unknown"] },
    ]);
  });

  it("shows tokens without any budget", () => {
    expect(liveValue(live(), "Tokens")).toEqual(["12,500"]);
    expect(JSON.stringify(liveFields(live()))).not.toMatch(/budget/i);
  });

  it("says when a fang has not reported tokens yet", () => {
    expect(liveValue(live({ tokens: null }), "Tokens")).toEqual(["none reported"]);
  });

  it("shows the actual cost of the card per phase, unknown when a price is missing", () => {
    const cost = {
      project: "app",
      card: "APP-1",
      phases: [
        { phase: "implement", costUsd: 1.5, calls: 3, unknownCostCalls: 0 },
        { phase: "review", costUsd: null, calls: 1, unknownCostCalls: 1 },
      ],
    };
    expect(liveValue(live(), "Cost", cost)).toEqual(["implement: $1.50", "review: unknown"]);
  });

  it("shows the question, error, report and changed files", () => {
    const d = live({
      question: "Which?",
      error: "error: boom",
      report: "done: ok",
      changedFiles: ["a", "b"],
    });
    expect(liveValue(d, "Waiting for an answer")).toEqual(["Which?"]);
    expect(liveValue(d, "Last error")).toEqual(["error: boom"]);
    expect(liveValue(d, "Last report")).toEqual(["done: ok"]);
    expect(liveValue(d, "Changed files")).toEqual(["a", "b"]);
  });

  it("says none for what a fang does not have", () => {
    expect(liveValue(live(), "Waiting for an answer")).toEqual(["none"]);
    expect(liveValue(live({ changedFiles: [] }), "Changed files")).toEqual(["none"]);
  });

  it("says when there is no worktree to compare", () => {
    expect(liveValue(live(), "Changed files")).toEqual(["no worktree"]);
  });
});

describe("a card's actions", () => {
  it.each([
    ["backlog", ["lick", "github"]],
    ["ready", ["bite", "github"]],
    ["awaiting_approval", ["approve", "github"]],
    ["blocked", ["retry", "github"]],
    ["done", ["github"]],
  ] as const)("offers the actions of a %s card", (status, actions) => {
    expect(cardActions(card({ status }))).toEqual(actions);
  });

  it("offers no GitHub link without an issue", () => {
    expect(cardActions(card({ status: "done", issue: undefined }))).toEqual([]);
  });
});

describe("closing the modal", () => {
  it("counts a tap on the dialog's backdrop as outside", () => {
    const dialog = new EventTarget();
    expect(isOutsideTap({ target: dialog, currentTarget: dialog })).toBe(true);
  });

  it("keeps the modal open on a tap on its content", () => {
    expect(isOutsideTap({ target: new EventTarget(), currentTarget: new EventTarget() })).toBe(false);
  });
});

describe("live updates of an open modal", () => {
  const session = (project: string) => ({ type: "session.updated", session: { project } }) as ServerMessage;
  const message = (sessionId: string) => ({ type: "chat.message", message: { sessionId } }) as ServerMessage;

  it("refreshes on a card or session update of the project", () => {
    const update: ServerMessage = { type: "card.updated", project: "app", cardId: "APP-2", status: "ready" };
    expect(changesCardDetails(update, "app", null)).toBe(true);
    expect(changesCardDetails(session("app"), "app", null)).toBe(true);
  });

  it("refreshes on a message of the card's fang", () => {
    expect(changesCardDetails(message("s1"), "app", "s1")).toBe(true);
  });

  it("ignores other projects and other sessions", () => {
    expect(changesCardDetails(session("other"), "app", null)).toBe(false);
    expect(changesCardDetails(message("s2"), "app", "s1")).toBe(false);
  });
});

describe("a card's id in the details", () => {
  const issue = (singleRepo: boolean) =>
    cardSections({ ...card(), id: "web#12" }, singleRepo)
      .flatMap((s) => s.fields)
      .find((f) => f.label === "ID")?.values;

  it("shows #number in a single-repo project", () => {
    expect(issue(true)).toEqual(["#12"]);
  });

  it("shows repo#number in a multi-repo project", () => {
    expect(issue(false)).toEqual(["web#12"]);
  });
});

import { describe, expect, it } from "vitest";
import {
  AnalysisFinding,
  AnalysisProposal,
  AnalysisReport,
  ChatMessage,
  canTransition,
  PROPOSAL_STATES,
  PROPOSAL_TRANSITIONS,
  parseAnalysisReport,
  ReviewState,
  transition,
} from "./index";

const evidence = { source: "inspector", ref: "inspect_cards", quote: "3 cards blocked" };
const finding = { title: "Blocked cards", detail: "Three cards are blocked.", evidence: [evidence] };

describe("boros-analysis schema", () => {
  it("refuses a finding without evidence", () => {
    expect(AnalysisFinding.safeParse({ ...finding, evidence: [] }).success).toBe(false);
    expect(AnalysisFinding.safeParse({ title: "x", detail: "y" }).success).toBe(false);
    expect(
      AnalysisReport.safeParse({ type: "backlog", summary: "s", findings: [{ ...finding, evidence: [] }] })
        .success,
    ).toBe(false);
  });
  it("accepts a report whose findings cite evidence", () => {
    const r = AnalysisReport.parse({ type: "backlog", summary: "s", findings: [finding] });
    expect(r.findings[0]?.proposals).toEqual([]);
  });
  it("reads the report from a fenced block and names why it cannot", () => {
    const report = { type: "open", summary: "s", findings: [finding] };
    expect(parseAnalysisReport(`done\n\`\`\`boros-analysis\n${JSON.stringify(report)}\n\`\`\``).ok).toBe(
      true,
    );
    expect(parseAnalysisReport("nothing").ok).toBe(false);
    expect(parseAnalysisReport("```boros-analysis\n{bad\n```").ok).toBe(false);
  });
});

describe("analysis proposals", () => {
  it("parses each proposal on its own as an existing command shape", () => {
    const proposals: [string, unknown][] = [
      ["a head command", { action: "run_command", command: "eat" }],
      ["an operator action", { action: "bask", reason: "ci is red" }],
      ["a heart action", { action: "run_doctor", reason: "check the runtimes" }],
      ["a cancel", { action: "cancel_card", card: "#12", reason: "obsolete" }],
      ["a retry", { action: "retry_card", card: "#12", reason: "ci was down" }],
      ["a card update", { action: "update_card", card: "#12", reason: "narrow it", changes: { title: "x" } }],
      [
        "a priority change",
        { action: "set_priority", cards: [{ card: "boros#1", priority: "high" }], reason: "first" },
      ],
    ];
    for (const [name, proposal] of proposals) {
      expect(AnalysisProposal.safeParse(proposal).success, name).toBe(true);
    }
  });
  it("refuses a set_priority with a priority or rank the heart would refuse", () => {
    const base = { action: "set_priority", reason: "x" };
    const ok = { card: "boros#1", priority: "high" };
    expect(AnalysisProposal.safeParse({ ...base, cards: [ok] }).success).toBe(true);
    expect(AnalysisProposal.safeParse({ ...base, cards: [{ ...ok, priority: "urgent" }] }).success).toBe(
      false,
    );
    expect(AnalysisProposal.safeParse({ ...base, cards: [{ ...ok, rank: 0 }] }).success).toBe(false);
  });
  it("refuses a set_priority whose card is not a card's own id", () => {
    const base = { action: "set_priority", reason: "x" };
    expect(
      AnalysisProposal.safeParse({ ...base, cards: [{ card: "HEART-1", priority: "high" }] }).success,
    ).toBe(true);
    expect(AnalysisProposal.safeParse({ ...base, cards: [{ card: "#1", priority: "high" }] }).success).toBe(
      false,
    );
  });
  it("refuses a set_priority that names a card twice", () => {
    const cards = [
      { card: "boros#1", priority: "high" },
      { card: "boros#1", priority: "low" },
    ];
    expect(AnalysisProposal.safeParse({ action: "set_priority", cards, reason: "x" }).success).toBe(false);
  });
  it("refuses an update_card whose changes the heart would refuse", () => {
    const base = { action: "update_card", card: "#12", reason: "x" };
    expect(AnalysisProposal.safeParse({ ...base, changes: { priority: "low", rank: 2 } }).success).toBe(true);
    expect(AnalysisProposal.safeParse({ ...base, changes: {} }).success).toBe(false);
    expect(AnalysisProposal.safeParse({ ...base, changes: { risk: "low" } }).success).toBe(false);
    expect(AnalysisProposal.safeParse({ ...base, changes: { priority: "urgent" } }).success).toBe(false);
    expect(
      AnalysisProposal.safeParse({ ...base, changes: { description: "a", descriptionAppend: "b" } }).success,
    ).toBe(false);
  });
  it("refuses an action that is not a command shape", () => {
    expect(AnalysisProposal.safeParse({ action: "drop_database", reason: "x" }).success).toBe(false);
    expect(AnalysisProposal.safeParse({ action: "cancel_card", card: "#12" }).success).toBe(false);
  });
});

describe("review API schemas", () => {
  it("carries a review on a chat message", () => {
    const review = ReviewState.parse({
      type: "backlog",
      report: { type: "backlog", summary: "s", findings: [finding] },
      at: "2026-12-19T00:00:00Z",
    });
    const m = ChatMessage.parse({ id: "1", sessionId: "s", role: "assistant", text: "t", at: "a", review });
    expect(m.review?.applied).toEqual([]);
  });
});

describe("proposal states (ADR 0111)", () => {
  const allowed: Record<string, string[]> = {
    pending: ["running", "skipped"],
    running: ["applied", "failed", "waiting_confirmation"],
    waiting_confirmation: ["running", "failed"],
    failed: ["running", "skipped"],
    applied: [],
    skipped: [],
  };

  it("rejects every transition the ADR does not allow", () => {
    for (const from of PROPOSAL_STATES)
      for (const to of PROPOSAL_STATES) {
        const ok = allowed[from]?.includes(to) ?? false;
        expect(canTransition(from, to), `${from} -> ${to}`).toBe(ok);
        if (ok) expect(transition(from, to)).toBe(to);
        else expect(() => transition(from, to), `${from} -> ${to}`).toThrow();
      }
    expect(Object.keys(PROPOSAL_TRANSITIONS).sort()).toEqual([...PROPOSAL_STATES].sort());
  });
});

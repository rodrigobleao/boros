import { describe, expect, it } from "vitest";
import {
  allowed,
  canStart,
  lastCostLine,
  proposalLabels,
  proposalLine,
  reviewChanged,
  stateOf,
  stateText,
} from "./analysis";

describe("analysis report", () => {
  it("reads the chat again when the heart says its report changed", () => {
    expect(reviewChanged({ type: "review.updated", sessionId: "c1", project: "app" }, "c1")).toBe(true);
    expect(reviewChanged({ type: "review.updated", sessionId: "c2", project: "app" }, "c1")).toBe(false);
    expect(reviewChanged({ type: "actions.updated" } as never, "c1")).toBe(false);
  });

  it("starts only when the type list and the last cost are loaded", () => {
    expect(canStart({ typesLoaded: true, costLoaded: false, pending: false })).toBe(false);
    expect(canStart({ typesLoaded: false, costLoaded: true, pending: false })).toBe(false);
    expect(canStart({ typesLoaded: true, costLoaded: true, pending: true })).toBe(false);
    expect(canStart({ typesLoaded: true, costLoaded: true, pending: false })).toBe(true);
  });
});

describe("proposal labels", () => {
  it("tells the near-term and long-term lick all proposals apart", () => {
    const near = proposalLine({ action: "run_command", command: "lick_all", lane: "near-term" } as never);
    const long = proposalLine({ action: "run_command", command: "lick_all", lane: "long-term" } as never);
    expect(near).toBe("run_command lick_all near-term");
    expect(long).toBe("run_command lick_all long-term");
  });

  it("shows a proposal as text: action, card and reason, with nothing to apply", () => {
    expect(proposalLine({ action: "cancel_card", card: "#4", reason: "duplicate of #3" } as never)).toBe(
      "cancel_card #4: duplicate of #3",
    );
  });

  it("names the command of a run_command proposal so eat and bask differ", () => {
    const eat = proposalLine({ action: "run_command", command: "eat" } as never);
    const bask = proposalLine({ action: "run_command", command: "bask" } as never);
    expect(eat).toBe("run_command eat");
    expect(bask).toBe("run_command bask");
  });
});

describe("cost before an analysis", () => {
  it("shows the measured cost of the last analysis of its type", () => {
    const line = lastCostLine("backlog", {
      last: { costUsd: 0.4567, tokens: 1200, at: "2026-12-18T09:00:00Z" },
    });
    expect(line).toBe(
      "The last backlog analysis cost $0.46 (1200 tokens), measured when it ended at 2026-12-18T09:00:00Z.",
    );
  });

  it("never estimates when none finished", () => {
    const line = lastCostLine("backlog", { last: null });
    expect(line).toContain("no measured cost");
    expect(line).not.toMatch(/\$/);
  });

  it("tells two set_priority proposals with the same count and reason apart", () => {
    const a = proposalLine({
      action: "set_priority",
      cards: [{ card: "#1", priority: "high" }],
      reason: "reorder",
    } as never);
    const b = proposalLine({
      action: "set_priority",
      cards: [{ card: "#2", priority: "low", rank: 3 }],
      reason: "reorder",
    } as never);
    expect(a).toBe("set_priority #1 high: reorder");
    expect(b).toBe("set_priority #2 low rank 3: reorder");
  });

  it("shows the fields an update_card proposal changes", () => {
    expect(
      proposalLine({
        action: "update_card",
        card: "#4",
        changes: { title: "New", priority: "high" },
      } as never),
    ).toBe('update_card #4 (title="New", priority="high")');
  });
});

describe("proposal actions", () => {
  it("names every proposal of a report distinctly, lick all near-term and long-term by lane (F26)", () => {
    const lick = (lane?: string) => ({
      action: "run_command",
      command: "lick_all",
      ...(lane ? { lane } : {}),
    });
    const f = (proposals: unknown[]) => ({
      title: "t",
      detail: "d",
      severity: "info",
      evidence: [],
      proposals,
    });
    const labels = proposalLabels({
      type: "backlog",
      summary: "s",
      findings: [f([lick("near-term"), lick("long-term")]), f([lick()])],
    } as never).flat();
    expect(new Set(labels).size).toBe(labels.length);
    expect(labels[1]).toBe("run_command lick_all long-term");
    expect(proposalLine(lick() as never)).toBe("run_command lick_all near-term");
  });

  it("allows Apply and Skip only on a pending or failed proposal", () => {
    expect(allowed("pending")).toEqual({ apply: true, skip: true });
    expect(allowed("failed")).toEqual({ apply: true, skip: true });
    for (const s of ["running", "waiting_confirmation", "applied", "skipped"] as const)
      expect(allowed(s)).toEqual({ apply: false, skip: false });
    expect(stateText({ state: "failed", reason: "boom" })).toBe("failed: boom");
  });
});

describe("states of an older review", () => {
  it("reads a finding saved as applied or skipped as such, so no Apply is offered (F4)", () => {
    const review = {
      applied: [0],
      skipped: [1],
      report: { findings: [] },
    } as never;
    expect(stateOf(review, 0, 0).state).toBe("applied");
    expect(stateOf(review, 1, 0).state).toBe("skipped");
    expect(stateOf(review, 2, 0).state).toBe("pending");
  });
});

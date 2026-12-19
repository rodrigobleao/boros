import type { ReviewState } from "@boros/shared";
import { describe, expect, it } from "vitest";
import {
  applicableFindings,
  findingState,
  findingsBody,
  lastCostLine,
  pdfFileName,
  reportLines,
  reportPdf,
  reviewChanged,
  reviewPath,
} from "./analysis";

const finding = (title: string, proposals: unknown[] = []) => ({
  title,
  detail: "d",
  severity: "high" as const,
  evidence: [{ source: "inspector" as const, ref: "inspect_cards", quote: "q (x)" }],
  proposals,
});
const cancel = { action: "cancel_card", card: "#4", reason: "duplicate" };

const review = (over: Partial<ReviewState> = {}): ReviewState =>
  ({
    type: "backlog",
    report: {
      type: "backlog",
      summary: "Two findings",
      findings: [
        finding("Duplicate card", [cancel]),
        finding("Stale card", [cancel]),
        finding("Only a note"),
      ],
    },
    applied: [],
    skipped: [],
    at: "2026-12-19T10:00:00Z",
    ...over,
  }) as ReviewState;

describe("analysis report", () => {
  it("applies one finding on its own", () => {
    expect(reviewPath("chat 1", "apply")).toBe("/api/chats/chat%201/review/apply");
    expect(findingsBody([1])).toEqual({ findings: [1] });
  });

  it("reads the chat again when the heart says its report changed", () => {
    expect(reviewChanged({ type: "review.updated", sessionId: "c1", project: "app" }, "c1")).toBe(true);
    expect(reviewChanged({ type: "review.updated", sessionId: "c2", project: "app" }, "c1")).toBe(false);
    expect(reviewChanged({ type: "actions.updated" } as never, "c1")).toBe(false);
  });

  it("offers only open findings that have a proposal", () => {
    expect(applicableFindings(review({ applied: [0] }))).toEqual([1]);
    expect(findingState(review({ skipped: [2] }), 2)).toBe("skipped");
    expect(findingState(review({ applied: [0] }), 0)).toBe("applied");
  });

  it("exports the report as a PDF with its findings and a valid xref", () => {
    const pdf = reportPdf(review());
    expect(pdf.startsWith("%PDF-1.4")).toBe(true);
    expect(pdf.trimEnd().endsWith("%%EOF")).toBe(true);
    expect(pdf).toContain("Duplicate card");
    expect(pdf).toContain("\\(x\\)");
    const xref = Number(/startxref\n(\d+)/.exec(pdf)?.[1]);
    expect(pdf.slice(xref, xref + 4)).toBe("xref");
    const first = Number(/xref\n0 \d+\n0000000000 65535 f \n(\d{10})/.exec(pdf)?.[1]);
    expect(pdf.slice(first, first + 7)).toBe("1 0 obj");
  });

  it("splits a long report over pages", () => {
    const many = Array.from({ length: 40 }, (_, i) => finding(`Finding ${i}`));
    const pdf = reportPdf(review({ report: { type: "backlog", summary: "s", findings: many } as never }));
    expect(Number(/\/Count (\d+)/.exec(pdf)?.[1])).toBeGreaterThan(1);
    expect(reportLines(review()).join("\n")).toContain("Proposal: cancel_card #4: duplicate");
    expect(pdfFileName(review())).toBe("backlog-analysis-2026-12-19.pdf");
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
});

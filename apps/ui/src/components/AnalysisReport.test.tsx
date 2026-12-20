import type { ReviewState } from "@boros/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AnalysisReport } from "./AnalysisReport";

const evidence = [{ source: "inspector", ref: "inspect_cards", quote: "x" }];
const lick = (lane?: string) => ({ action: "run_command", command: "lick_all", ...(lane ? { lane } : {}) });
const review = (proposals: Record<string, unknown> = {}, chat: string | undefined = "c1"): ReviewState =>
  ({
    type: "backlog",
    chat,
    at: "2026-12-20T00:00:00Z",
    applied: [],
    skipped: [],
    proposals,
    report: {
      type: "backlog",
      summary: "s",
      findings: [
        {
          title: "A",
          detail: "d",
          severity: "info",
          evidence,
          proposals: [lick("near-term"), lick("long-term")],
        },
        { title: "B", detail: "d", severity: "info", evidence, proposals: [lick()] },
      ],
    },
  }) as unknown as ReviewState;

const render = (r: ReviewState) =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <AnalysisReport review={r} />
    </QueryClientProvider>,
  );

describe("AnalysisReport", () => {
  it("offers Apply and Skip on each open proposal with a distinct label", () => {
    const html = render(review());
    expect(html).toContain("Apply run_command lick_all near-term");
    expect(html).toContain("Apply run_command lick_all long-term");
    expect((html.match(/>Apply</g) ?? []).length).toBe(3);
    // The unlaned lick all is the near-term one and says so, apart from the explicit one in finding A.
    expect(html).toContain("(finding 2, proposal 1)");
  });

  it("shows a failed proposal with its reason and offers a retry, and none on an applied one", () => {
    const html = render(
      review({
        "0.0": { state: "failed", reason: "no such card" },
        "0.1": { state: "applied" },
        "1.0": { state: "waiting_confirmation", pendingId: "p" },
      }),
    );
    expect(html).toContain("failed: no such card");
    expect(html).toContain(">Retry<");
    expect(html).toContain("[applied]");
    expect(html).toContain("waiting for your confirmation");
    expect((html.match(/>Skip</g) ?? []).length).toBe(1);
  });
});

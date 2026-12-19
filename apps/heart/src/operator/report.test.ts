import { describe, expect, it } from "vitest";
import { failedReportText, parseOperatorReport, reportText } from "./report";

const steps = {
  diagnose: "A broken fixture blocked three cards.",
  mitigate: "Lowered the priority of the cards it would block.",
  fix: "Filed a FIX card for the fixture.",
  verify: "No card blocked since.",
  verified: true,
};
const block = (value: unknown) => `Done.\n\n\`\`\`boros-operator\n${JSON.stringify(value)}\n\`\`\`\n`;
const incident = { id: 7, detector: "bursts", summary: "3 cards of app were blocked within 30 minutes" };

describe("parseOperatorReport", () => {
  it("reads the four steps and the verification from the last block", () => {
    const parsed = parseOperatorReport(`${block({ ...steps, verified: false })}${block(steps)}`);
    expect(parsed).toEqual({ ok: true, report: steps });
  });

  it("rejects a reply without a block, with invalid JSON or with a step missing", () => {
    expect(parseOperatorReport("nothing here")).toMatchObject({
      ok: false,
      why: expect.stringMatching(/no/),
    });
    expect(parseOperatorReport("```boros-operator\n{nope\n```")).toMatchObject({ ok: false });
    const { fix: _fix, ...withoutFix } = steps;
    expect(parseOperatorReport(block(withoutFix))).toMatchObject({
      ok: false,
      why: expect.stringContaining("fix"),
    });
  });
});

describe("reportText", () => {
  it("gives the four steps in order and every action with its result", () => {
    const text = reportText(incident, steps, [
      { tool: "boros_create_cards", result: "Cards made: FIX-1 → app#9." },
    ]);
    const order = ["**Diagnose.**", "**Mitigate.**", "**Fix.**", "**Verify.**"].map((s) => text.indexOf(s));
    expect(order.every((at, i) => at > 0 && (i === 0 || at > (order[i - 1] ?? 0)))).toBe(true);
    expect(text).toContain("`boros_create_cards`: Cards made: FIX-1 → app#9.");
    expect(text).toContain("incident #7 (bursts)");
    expect(text).toContain("mitigated");
  });

  it("says when no action was taken and the incident stays open", () => {
    const text = reportText(incident, { ...steps, verified: false }, []);
    expect(text).toContain("No action taken.");
    expect(text).toContain("stays open");
  });
});

describe("failedReportText", () => {
  it("names why the report is missing and what the operator ran", () => {
    const text = failedReportText(incident, "no `boros-operator` block", [
      { tool: "boros_retry_card", result: "ok" },
    ]);
    expect(text).toContain("without its four-step report (no `boros-operator` block)");
    expect(text).toContain("`boros_retry_card`");
  });
});

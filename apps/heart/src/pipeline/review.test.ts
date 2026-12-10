import { describe, expect, it } from "vitest";
import type { ReviewFinding } from "../sessions/protocol";
import { confirmed, followUpsOf, hasEvidence, reviewComment, triage } from "./review";

const blocking = (summary: string, extra: Partial<ReviewFinding> = {}): ReviewFinding => ({
  severity: "blocking",
  summary,
  ...extra,
});

describe("triage of a verdict's findings", () => {
  it("keeps for the verifier only blocking findings with evidence or a rule", () => {
    const withEvidence = blocking("a", { evidence: "1: x" });
    const withRule = blocking("b", { rule: "AGENTS.md" });
    const bare = blocking("c");
    const t = triage("changes", [withEvidence, withRule, bare]);
    expect(t.blocking).toEqual([withEvidence, withRule]);
    expect(t.unsupported).toEqual([bare]);
  });

  it("sorts nits and pre-existing findings apart", () => {
    const nit: ReviewFinding = { severity: "nit", summary: "rename" };
    const old: ReviewFinding = { severity: "pre_existing", summary: "old bug", file: "lib/a.ts" };
    const t = triage("changes", [nit, old]);
    expect(t).toEqual({ blocking: [], unsupported: [], nits: [nit], preExisting: [old] });
  });

  it("reads an approving verdict's blocking findings as nits", () => {
    const f = blocking("a", { evidence: "x" });
    expect(triage("approve", [f]).nits).toEqual([f]);
  });

  it("does not count blank evidence", () => {
    expect(hasEvidence(blocking("a", { evidence: "  " }))).toBe(false);
  });
});

describe("the verifier's confirmation", () => {
  const findings = [blocking("a", { rule: "r" }), blocking("b", { rule: "r" }), blocking("c", { rule: "r" })];

  it("keeps exactly the confirmed findings; one left out is not confirmed", () => {
    const r = confirmed(findings, {
      findings: [
        { finding: 1, confirmed: true, why: "" },
        { finding: 2, confirmed: false, why: "already tested" },
      ],
    });
    expect(r.confirmed.map((f) => f.summary)).toEqual(["a"]);
    expect(r.rejected.map((x) => [x.finding.summary, x.why])).toEqual([
      ["b", "already tested"],
      ["c", "the verifier did not confirm it"],
    ]);
  });

  it("keeps every finding when the verifier gave no answer", () => {
    expect(confirmed(findings, null)).toEqual({ confirmed: findings, rejected: [] });
  });
});

describe("pre-existing findings", () => {
  it("become follow-up findings when they name a file", () => {
    const r = followUpsOf([
      {
        severity: "pre_existing",
        summary: "leaks a handle",
        file: "lib/a.ts",
        line: "4",
        evidence: "4: open()",
      },
      { severity: "pre_existing", summary: "somewhere" },
    ]);
    expect(r.filed).toEqual([
      {
        title: "leaks a handle",
        path: "lib/a.ts",
        detail: "Found by the review of another card at line 4: leaks a handle\nEvidence: 4: open()",
      },
    ]);
    expect(r.unfiled.map((f) => f.summary)).toEqual(["somewhere"]);
  });
});

describe("the review's pull request comment", () => {
  it("is null when nothing was set aside", () => {
    expect(reviewComment({ nits: [], unsupported: [], rejected: [], unfiled: [] })).toBeNull();
  });

  it("lists nits and set-aside findings with their reasons", () => {
    const body = reviewComment({
      nits: [{ severity: "nit", summary: "rename x", file: "a.ts", line: "1" }],
      unsupported: [blocking("feels wrong")],
      rejected: [{ finding: blocking("no test", { rule: "testing.md" }), why: "a.test.ts covers it" }],
      unfiled: [],
    });
    expect(body).toContain("- a.ts:1: rename x");
    expect(body).toContain("no evidence and no rule cited\n\n- feels wrong");
    expect(body).toContain("- no test (testing.md) — a.test.ts covers it");
  });
});

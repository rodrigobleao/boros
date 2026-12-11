import { describe, expect, it } from "vitest";
import { Db } from "../db/database";
import type { ChewVerdict, ReviewFinding } from "../sessions/protocol";
import {
  anchorableLines,
  batchedReview,
  confirmed,
  followUpsOf,
  hasEvidence,
  ReviewLedger,
  recheck,
  reviewComment,
  settle,
  triage,
} from "./review";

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

describe("findings tracked across two rounds (HEART-103)", () => {
  const key = { project: "app", card: "APP-1", pr: 1 };
  const found = (summary: string, extra: Partial<ReviewFinding> = {}) =>
    blocking(summary, { file: "src/a.ts", line: "1", evidence: `1: ${summary}`, ...extra });

  /** One round as the heart runs it: the verifier confirms everything but `refuted`. */
  function run(ledger: ReviewLedger, round: number, verdict: ChewVerdict, refuted: string[] = []) {
    const earlier = ledger.list(key);
    const { raised, repeated } = recheck(verdict, earlier);
    const sorted = triage(verdict.verdict, raised);
    const settled = settle(earlier, round, {
      verdict,
      confirmed: sorted.blocking.filter((f) => !refuted.includes(f.summary)),
      rejected: sorted.blocking
        .filter((f) => refuted.includes(f.summary))
        .map((finding) => ({ finding, why: "not in the code" })),
    });
    ledger.save(key, settled.changed);
    return { ...settled, repeated };
  }
  const changes = (findings: ReviewFinding[], previous?: ChewVerdict["previous"]): ChewVerdict => ({
    verdict: "changes",
    findings,
    previous,
  });
  const approving: ChewVerdict = { verdict: "approve", findings: [], previous: [] };
  const states = (ledger: ReviewLedger) => ledger.list(key).map((f) => [f.id, f.state]);
  const twoFindings = () => {
    const ledger = new ReviewLedger(new Db(":memory:"));
    run(ledger, 1, changes([found("drops a card"), found("loses the order")]));
    return ledger;
  };

  it("keeps each finding's state from the first round to the second", () => {
    const ledger = twoFindings();
    const second = run(
      ledger,
      2,
      changes(
        [],
        [
          { finding: 1, state: "resolved" },
          { finding: 2, state: "open" },
        ],
      ),
    );
    expect(states(ledger)).toEqual([
      [1, "resolved"],
      [2, "open"],
    ]);
    expect(second.sent.map((f) => f.id)).toEqual([2]);
    expect(second.resolved.map((f) => f.id)).toEqual([1]);
    expect(ledger.list(key)[1]).toMatchObject({ openedRound: 1, updatedRound: 2 });
  });

  it("does not raise a resolved finding again, named by number or by its file and summary", () => {
    const ledger = twoFindings();
    run(ledger, 2, approving);
    const third = run(ledger, 3, changes([found("Drops a card."), found("order is lost", { previous: 2 })]));
    expect(third.sent).toEqual([]);
    expect(third.repeated.map((f) => f.previous)).toEqual([1, 2]);
    expect(states(ledger)).toEqual([
      [1, "resolved"],
      [2, "resolved"],
    ]);
  });

  it("raises a resolved finding again when the code regressed", () => {
    const ledger = twoFindings();
    run(ledger, 2, approving);
    const third = run(ledger, 3, changes([found("drops a card", { previous: 1, regressed: true })]));
    expect(third.sent.map((f) => [f.id, f.state])).toEqual([[1, "open"]]);
  });

  it("keeps a finding resolved when the verifier does not confirm its regression", () => {
    const ledger = twoFindings();
    run(ledger, 2, approving);
    run(ledger, 3, changes([found("drops a card", { previous: 1, regressed: true })]), ["drops a card"]);
    expect(states(ledger)[0]).toEqual([1, "resolved"]);
  });

  it("disputes a finding the verifier does not confirm", () => {
    const ledger = new ReviewLedger(new Db(":memory:"));
    run(ledger, 1, changes([found("drops a card")]), ["drops a card"]);
    expect(ledger.list(key)).toMatchObject([
      { id: 1, state: "disputed", why: "the verifier did not confirm it: not in the code" },
    ]);
  });

  it("disputes what the fang says is wrong until the next review insists", () => {
    const ledger = twoFindings();
    ledger.dispute(key, [{ finding: "F1", why: "criterion 2 asks for it" }, { finding: 2 }, "nonsense"]);
    expect(states(ledger)).toEqual([
      [1, "disputed"],
      [2, "open"],
    ]);
    run(ledger, 2, changes([], [{ finding: 1, state: "open" }]));
    expect(states(ledger)[0]).toEqual([1, "open"]);
  });

  it("leaves an open finding the review does not mention open while the card goes back", () => {
    const ledger = twoFindings();
    run(ledger, 2, changes([found("a new problem")]));
    expect(states(ledger)).toEqual([
      [1, "open"],
      [2, "open"],
      [3, "open"],
    ]);
  });

  it("keeps the findings of one pull request apart from another's", () => {
    expect(twoFindings().list({ ...key, pr: 2 })).toEqual([]);
  });
});

describe("the one review of a round (HEART-103)", () => {
  const diff = [
    "diff --git a/src/a.ts b/src/a.ts",
    "--- a/src/a.ts",
    "+++ b/src/a.ts",
    "@@ -1,3 +1,3 @@",
    " one",
    "-two",
    "+++ two",
    " three",
    "@@ -10 +10,2 @@",
    " ten",
    "+eleven",
    "diff --git a/gone.ts b/gone.ts",
    "--- a/gone.ts",
    "+++ /dev/null",
    "@@ -1 +0,0 @@",
    "-x",
  ].join("\n");

  it("anchors only to lines the new side of the diff shows", () => {
    expect([...anchorableLines(diff)]).toEqual([["src/a.ts", new Set([1, 2, 3, 10, 11])]]);
  });

  it("puts findings on their lines and keeps the others in the body with their evidence", () => {
    const tracked = { state: "open" as const, openedRound: 1, updatedRound: 1 };
    const posted = batchedReview({
      round: 1,
      diff,
      sent: [
        { ...tracked, id: 1, summary: "on the diff", file: "src/a.ts", line: "2", evidence: "2: two" },
        { ...tracked, id: 2, summary: "off the diff", file: "src/a.ts", line: "50", evidence: "50: x" },
      ],
      resolved: [],
      repeated: [],
      nits: [{ severity: "nit", summary: "rename", file: "src/a.ts", line: "11" }],
      notes: null,
    });
    expect(posted?.comments.map((c) => [c.path, c.line])).toEqual([
      ["src/a.ts", 2],
      ["src/a.ts", 11],
    ]);
    expect(posted?.comments[0]?.body).toContain("2: two");
    expect(posted?.body).toContain("off the diff [F2]\n   Evidence: 50: x");
    expect(posted?.body).not.toContain("2: two");
  });

  it("posts nothing when there is nothing to say", () => {
    const quiet = { round: 1, diff, sent: [], resolved: [], repeated: [], nits: [], notes: null };
    expect(batchedReview(quiet)).toBeNull();
  });
});

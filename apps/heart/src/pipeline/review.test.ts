import { StoryFinding } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { Db } from "../db/database";
import type { ChewVerdict, ReviewFinding } from "../sessions/protocol";
import {
  anchorableLines,
  batchedReview,
  confirmed,
  earlierSection,
  fixText,
  followUpsOf,
  hasEvidence,
  lateFindings,
  mergeVerdicts,
  openedCode,
  ReviewLedger,
  recheck,
  recordOpened,
  reviewComment,
  settle,
  touchedLines,
  triage,
  verifierList,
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

describe("finding identity and deferral across rounds (boros#1279)", () => {
  const key = { project: "app", card: "APP-1", pr: 1 };
  const quoted = "12: cards.filter((c) => c.ok)";
  const changes = (findings: ReviewFinding[], previous?: ChewVerdict["previous"]): ChewVerdict => ({
    verdict: "changes",
    findings,
    previous,
  });
  let db = new Db(":memory:");
  const first = (): ReviewLedger => {
    db = new Db(":memory:");
    const ledger = new ReviewLedger(db);
    const verdict = changes([
      blocking("drops a card", { file: "src/a.ts", line: "12", evidence: quoted, class: "correctness" }),
    ]);
    const settled = settle([], 1, { verdict, confirmed: recheck(verdict, []).raised, rejected: [] });
    ledger.save(key, settled.changed);
    return ledger;
  };

  it("matches a reworded finding with the same file and anchor to the same identity", () => {
    const ledger = first();
    const reworded = blocking("the filter loses every cancelled card", {
      file: "src/a.ts",
      line: "14",
      evidence: "14: cards.filter((c) => c.ok)",
    });
    const { raised } = recheck(changes([reworded]), ledger.list(key));
    expect(raised.map((f) => [f.previous, f.summary])).toEqual([
      [1, "the filter loses every cancelled card"],
    ]);
    const settled = settle(ledger.list(key), 2, {
      verdict: changes([reworded]),
      confirmed: raised,
      rejected: [],
    });
    expect(settled.sent.map((f) => f.id)).toEqual([1]);
    expect(settled.changed.map((f) => f.id)).toEqual([1]);
  });

  it("resolves a finding whose anchor code is gone under its own number", () => {
    const ledger = first();
    const other = blocking("a new bug", { file: "src/b.ts", evidence: "3: x", class: "correctness" });
    const settled = settle(ledger.list(key), 2, {
      verdict: changes([other]),
      confirmed: [other],
      rejected: [],
      anchorsGone: [1],
    });
    ledger.save(key, settled.changed);
    expect(ledger.list(key).map((f) => [f.id, f.state, f.openedRound, f.updatedRound])).toEqual([
      [1, "resolved", 1, 2],
      [2, "open", 2, 2],
    ]);
  });

  it("records a deferred finding with where it was filed and never raises it again", () => {
    const ledger = first();
    const style = blocking("rename the filter", {
      file: "src/a.ts",
      line: "20",
      evidence: "20: f()",
      class: "style",
    });
    const settled = settle(ledger.list(key), 2, {
      verdict: changes([style], [{ finding: 1, state: "resolved" }]),
      confirmed: [],
      rejected: [],
      deferred: [{ finding: style, filed: "filed as sweep item #7" }],
    });
    ledger.save(key, settled.changed);
    expect(ledger.list(key)[1]).toMatchObject({ id: 2, state: "deferred", why: "filed as sweep item #7" });
    const third = recheck(changes([{ ...style, summary: "Rename the filter." }]), ledger.list(key));
    expect(third.raised).toEqual([]);
    expect(third.repeated.map((f) => f.previous)).toEqual([2]);
    const essential = recheck(changes([{ ...style, class: "correctness" }]), ledger.list(key));
    expect(essential.raised.map((f) => f.previous)).toEqual([2]);
  });

  it("stores a deferred finding in a state the card story and older releases read", () => {
    const ledger = first();
    const style = blocking("rename the filter", { file: "src/a.ts", evidence: "20: f()", class: "style" });
    const settled = settle(ledger.list(key), 2, {
      verdict: changes([style]),
      confirmed: [],
      rejected: [],
      deferred: [{ finding: style, filed: "filed as sweep item #7" }],
    });
    ledger.save(key, settled.changed);
    const rows = db.all<Record<string, unknown>>("SELECT * FROM review_findings ORDER BY id");
    expect(rows.map((r) => [r.id, r.state])).toEqual([
      [1, "resolved"],
      [2, "resolved"],
    ]);
    expect(ledger.list(key)[1]).toMatchObject({ id: 2, state: "deferred", class: "style" });
    for (const r of rows)
      expect(() =>
        StoryFinding.parse({
          pr: r.pr,
          id: r.id,
          state: r.state,
          file: r.file,
          line: r.line,
          summary: r.summary,
          rule: r.rule,
          evidence: r.evidence,
          why: r.why,
          openedRound: r.opened_round,
          updatedRound: r.updated_round,
        }),
      ).not.toThrow();
  });

  it("keeps a finding's class when a later reviewer only says it is still open", () => {
    const ledger = first();
    const second = recheck(changes([], [{ finding: 1, state: "open" }]), ledger.list(key));
    expect(second.raised).toMatchObject([{ previous: 1, class: "correctness" }]);
    const settled = settle(ledger.list(key), 2, {
      verdict: changes([], [{ finding: 1, state: "open" }]),
      confirmed: second.raised,
      rejected: [],
    });
    expect(
      fixText(settled.sent[0] ?? { id: 0, state: "open", summary: "", openedRound: 0, updatedRound: 0 }),
    ).toContain("drops a card [F1] (correctness)");
  });

  it("tells the next reviewer where a deferred finding was filed", () => {
    expect(
      earlierSection([
        {
          id: 2,
          state: "deferred",
          summary: "rename",
          file: "src/a.ts",
          why: "filed as sweep item #7",
          openedRound: 2,
          updatedRound: 2,
        },
      ]),
    ).toContain("- F2 (deferred) src/a.ts: rename — filed as sweep item #7");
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

  it("lists blocking findings with their class and deferred findings with where they were filed", () => {
    const tracked = { openedRound: 2, updatedRound: 2 };
    const posted = batchedReview({
      round: 2,
      diff,
      sent: [
        {
          ...tracked,
          id: 3,
          state: "open",
          summary: "throws on empty",
          file: "src/b.ts",
          class: "correctness",
        },
      ],
      resolved: [],
      repeated: [],
      deferred: [
        {
          ...tracked,
          id: 4,
          state: "deferred",
          summary: "rename x",
          file: "src/a.ts",
          class: "style",
          why: "filed as sweep item #9",
        },
        {
          ...tracked,
          id: 5,
          state: "deferred",
          summary: "one more edge case",
          file: "src/b.test.ts",
          class: "tests",
          why: "joined sweep item #3",
        },
      ],
      nits: [],
      notes: null,
    });
    expect(posted?.body).toContain(
      "#### To fix (blocking)\n\n- [correctness] src/b.ts: throws on empty [F3]",
    );
    expect(posted?.body).toContain(
      "#### Deferred: new and not essential, so they do not block this card\n\n- [style] src/a.ts: rename x [F4] — filed as sweep item #9\n- [tests] src/b.test.ts: one more edge case [F5] — joined sweep item #3",
    );
  });

  it("posts nothing when there is nothing to say", () => {
    const quiet = { round: 1, diff, sent: [], resolved: [], repeated: [], nits: [], notes: null };
    expect(batchedReview(quiet)).toBeNull();
  });
});

describe("the dual first review's merged verdict (boros#1522)", () => {
  const verdict = (v: ChewVerdict["verdict"], findings: ReviewFinding[]): ChewVerdict => ({
    verdict: v,
    findings,
    previous: undefined,
  });

  it("asks for changes with both reviewers' findings, a finding both made once", () => {
    const a = blocking("x is never closed", { file: "src/a.ts", line: "3", evidence: "3: open()" });
    const b = blocking("y can be null", { file: "src/b.ts", line: "9", evidence: "9: y.z" });
    const same = blocking("X is never closed.", { file: "src/a.ts", line: "3", rule: "AGENTS.md" });
    const merged = mergeVerdicts(verdict("changes", [a, b]), verdict("changes", [same]));
    expect(merged.verdict).toBe("changes");
    expect(merged.findings).toEqual([{ ...a, rule: "AGENTS.md" }, b]);
  });

  it("dedupes the same claim made by both reviewers, the other place becoming a sibling", () => {
    const a = blocking("the input is not validated", { file: "src/a.ts", line: "3", evidence: "3: read()" });
    const b = blocking("The input is not validated", {
      file: "src/c.ts",
      line: "8",
      siblings: ["src/d.ts:2"],
    });
    const merged = mergeVerdicts(verdict("changes", [a]), verdict("changes", [b]));
    expect(merged.findings).toEqual([{ ...a, siblings: ["src/d.ts:2", "src/c.ts:8"] }]);
  });

  it("keeps the heavier severity of a finding both made", () => {
    const nit: ReviewFinding = { severity: "nit", summary: "leaks a handle", file: "src/a.ts" };
    const bug = blocking("leaks a handle", { file: "src/a.ts", evidence: "1: open()" });
    expect(mergeVerdicts(verdict("changes", [nit]), verdict("changes", [bug])).findings).toEqual([bug]);
  });

  it("keeps an approving reviewer's findings as nits, whatever the other one asks", () => {
    const approving = blocking("rename it", { file: "src/a.ts" });
    const merged = mergeVerdicts(verdict("approve", [approving]), verdict("changes", []));
    expect(merged.verdict).toBe("changes");
    expect(triage(merged.verdict, merged.findings).blocking).toEqual([]);
    expect(merged.findings).toEqual([{ ...approving, severity: "nit" }]);
  });

  it("keeps two reviewers' different claims about the same line and class as two findings", () => {
    const leak = blocking("the handle is never closed", {
      file: "src/a.ts",
      line: "3",
      evidence: "3: open()",
    });
    const race = blocking("two writers race on the handle", {
      file: "src/a.ts",
      line: "3",
      evidence: "3: open()",
    });
    const merged = mergeVerdicts(verdict("changes", [leak]), verdict("changes", [race]));
    expect(merged.findings).toEqual([leak, race]);
    const unclassified = mergeVerdicts(
      verdict("changes", [{ ...leak, class: undefined }]),
      verdict("changes", [{ ...race, class: undefined }]),
    );
    expect(unclassified.findings.map((f) => f.summary)).toEqual([leak.summary, race.summary]);
  });

  it("keeps one reviewer's own findings as it wrote them, merging only across reviewers", () => {
    const here = blocking("the input is not validated", {
      file: "src/a.ts",
      line: "3",
      evidence: "3: read()",
    });
    const there = blocking("the input is not validated", {
      file: "src/b.ts",
      line: "5",
      evidence: "5: read()",
    });
    const other = blocking("x leaks", { file: "src/c.ts", line: "3", evidence: "3: x" });
    const sameLine = blocking("y leaks", { file: "src/c.ts", line: "3", evidence: "3: x" });
    expect(
      mergeVerdicts(verdict("changes", [here, there, other, sameLine]), verdict("approve", [])).findings,
    ).toEqual([here, there, other, sameLine]);
  });

  it("approves only when both reviewers approve", () => {
    expect(mergeVerdicts(verdict("approve", []), verdict("approve", [])).verdict).toBe("approve");
  });
});

describe("a finding's siblings (boros#1522)", () => {
  const key = { project: "app", card: "APP-1", pr: 7 };
  const raised = blocking("an unchecked cast", {
    class: "correctness",
    file: "src/a.ts",
    line: "3",
    evidence: "3: x as T",
    siblings: ["src/b.ts:4 the same cast", "src/c.ts:9"],
  });

  it("reaches the fang's brief with the order to fix the whole class with a test that covers the set", () => {
    const { sent } = settle([], 1, {
      verdict: { verdict: "changes", findings: [raised], previous: undefined },
      confirmed: [raised],
      rejected: [],
    });
    const [first] = sent;
    expect(first?.siblings).toEqual(raised.siblings);
    expect(sent.map(fixText)).toEqual([
      "src/a.ts:3: an unchecked cast [F1] (correctness)\n   Evidence: 3: x as T\n   Siblings (fix the whole class, with a test that covers the set): src/b.ts:4 the same cast; src/c.ts:9",
    ]);
  });

  it("reaches the verifier with the finding", () => {
    expect(verifierList([raised])).toContain(
      "Siblings (same error elsewhere): src/b.ts:4 the same cast; src/c.ts:9",
    );
  });

  it("is kept across rounds and shown to the next reviewer, who checks the class", () => {
    const ledger = new ReviewLedger(new Db(":memory:"));
    const { changed } = settle([], 1, {
      verdict: { verdict: "changes", findings: [raised], previous: undefined },
      confirmed: [raised],
      rejected: [],
    });
    ledger.save(key, changed);
    const earlier = ledger.list(key);
    expect(earlier[0]?.siblings).toEqual(raised.siblings);
    const told = earlierSection(earlier);
    expect(told).toContain("Siblings: src/b.ts:4 the same cast; src/c.ts:9");
    expect(told).toContain("A finding with siblings is fixed only when its whole class is");
  });
});

describe("findings opened after the first review (boros#1522)", () => {
  const diff = [
    "diff --git a/src/a.ts b/src/a.ts",
    "--- a/src/a.ts",
    "+++ b/src/a.ts",
    "@@ -10,3 +10,3 @@",
    " keep",
    "-old",
    "+new",
    " keep",
  ].join("\n");

  it("reads the lines a fix changed from its diff", () => {
    expect(touchedLines(diff)).toEqual(new Map([["src/a.ts", new Set([11])]]));
  });

  it("tells a finding in code a fix changed from one in code no fix touched", () => {
    const touched = touchedLines(diff);
    expect(openedCode({ file: "src/a.ts", line: "12" }, touched)).toBe("fixed");
    expect(openedCode({ file: "src/a.ts", line: "40" }, touched)).toBe("unchanged");
    expect(openedCode({ file: "src/b.ts", line: "11" }, touched)).toBe("unchanged");
    expect(openedCode({ file: "src/a.ts" }, touched)).toBe("fixed");
    expect(openedCode({ file: "src/a.ts", line: "11" }, null)).toBe("unknown");
  });

  it("counts the share of findings opened after round 1 in a period, split by code changed or not", () => {
    const db = new Db(":memory:");
    const at = new Date("2026-12-10T12:00:00Z");
    const key = { project: "app", card: "APP-1", pr: 1 };
    recordOpened(db, key, 1, at, [
      { id: 1, code: "first" },
      { id: 2, code: "first" },
    ]);
    recordOpened(db, key, 2, at, [
      { id: 3, code: "unchanged" },
      { id: 4, code: "fixed" },
    ]);
    recordOpened(db, { ...key, project: "web" }, 2, at, [{ id: 1, code: "unchanged" }]);
    recordOpened(db, key, 2, new Date("2026-11-01T00:00:00Z"), [{ id: 9, code: "fixed" }]);
    const since = new Date("2026-12-04T00:00:00Z");
    const until = new Date("2026-12-11T00:00:00Z");
    expect(lateFindings(db, since, until, "app")).toEqual({
      opened: 4,
      late: 2,
      unchanged: 1,
      fixed: 1,
      unknown: 0,
      lateShare: 0.5,
      unchangedShare: 0.25,
      fixedShare: 0.25,
    });
    expect(lateFindings(db, since, until).opened).toBe(5);
  });
});

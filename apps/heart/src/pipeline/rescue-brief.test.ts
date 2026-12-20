import { describe, expect, it } from "vitest";
import { type RescueBriefInput, rescueBrief } from "./rescue-brief";

const CARD = [
  "## Card APP-1: Fix a",
  "- Write scope: src/a.ts, src/a.test.ts",
  "### Acceptance criteria",
  "- Given a, then b",
].join("\n");

const input = (over: Partial<RescueBriefInput> = {}): RescueBriefInput => ({
  card: CARD,
  where: "On the branch.",
  branch: "feat/x",
  pr: 42,
  head: "abc1234",
  rounds: [{ round: 1, findings: ["src/a.ts is wrong. [F1]\n   Evidence: src/a.ts:1 shows it"] }],
  unresolved: [],
  sections: [
    {
      key: "attempts",
      title: "Earlier attempts",
      body: "1. Card run started 2026-12-08: review_changes. Two rounds.",
    },
    { key: "ci", title: "CI evidence", body: "lint failed in src/a.ts" },
  ],
  ...over,
});

describe("the rescue brief", () => {
  it("names the review round the rescue fixes for, never always the third", () => {
    expect(rescueBrief(input())).toContain("### Review round 2 (rescue)");
    const later = rescueBrief(
      input({
        rounds: [
          { round: 4, findings: ["a [F1]"] },
          { round: 5, findings: ["b [F2]"] },
        ],
      }),
    );
    expect(later).toContain("### Review round 6 (rescue)");
    expect(later).not.toContain("Third review round");
  });

  it("holds each unresolved finding with evidence, the attempts, the CI evidence, branch, PR and head", () => {
    const text = rescueBrief(input());
    expect(text).toContain("Evidence: src/a.ts:1 shows it");
    expect(text).toContain("1. Card run started 2026-12-08: review_changes. Two rounds.");
    expect(text).toContain("lint failed in src/a.ts");
    expect(text).toContain("`feat/x`");
    expect(text).toContain("#42");
    expect(text).toContain("`abc1234`");
  });

  it("lists a finding still open from an earlier run once, and never repeats one a round of this run sent", () => {
    const text = rescueBrief(
      input({
        unresolved: [
          "src/a.ts is wrong. [F1]\n   Evidence: src/a.ts:1 shows it",
          "src/b.ts leaks. [F2]\n   Evidence: src/b.ts:9 keeps the handle",
        ],
      }),
    );
    expect(text).toContain("**Still unresolved from earlier reviews of this pull request:**");
    expect(text).toContain("Evidence: src/b.ts:9 keeps the handle");
    expect(text.split("[F1]")).toHaveLength(2);
  });

  it("truncates with a marker and never drops an unresolved finding", () => {
    const text = rescueBrief(
      input({ sections: [{ key: "ci", title: "CI evidence", body: "x".repeat(5000) }], limit: 1500 }),
    );
    expect(text).toContain("[… truncated:");
    expect(text).toContain("Evidence: src/a.ts:1 shows it");
    expect(text.length).toBeLessThanOrEqual(1500);
  });

  it("cuts a long prior stop reason to the limit and counts what it omitted", () => {
    const text = rescueBrief(
      input({
        sections: [{ key: "blocked", title: "Why the card was blocked before", body: "r".repeat(5000) }],
        limit: 1500,
      }),
    );
    expect(text.length).toBeLessThanOrEqual(1500);
    expect(text).toMatch(/\[… truncated: \d{4} characters/);
    expect(text).toContain("Evidence: src/a.ts:1 shows it");
  });

  it("keeps every finding even when they alone pass the limit", () => {
    const big = "f".repeat(3000);
    const text = rescueBrief(input({ rounds: [{ round: 1, findings: [big] }], limit: 500 }));
    expect(text).toContain(big);
    expect(text).toContain("[… truncated:");
  });

  it("keeps the branch, the pull request, the head commit, the write scope and the criteria when it cuts", () => {
    const text = rescueBrief(
      input({
        unresolved: ["src/b.ts leaks. [F2]\n   Evidence: src/b.ts:9 keeps the handle"],
        sections: [
          { key: "decisions", title: "Technical decisions and their rationale", body: "d".repeat(4000) },
          { key: "attempts", title: "Earlier attempts", body: "a".repeat(4000) },
          { key: "ci", title: "CI evidence", body: "c".repeat(4000) },
        ],
        limit: 2000,
      }),
    );
    for (const fact of [
      "`feat/x`",
      "#42",
      "`abc1234`",
      "- Write scope: src/a.ts, src/a.test.ts",
      "- Given a, then b",
      "Evidence: src/a.ts:1 shows it",
      "Evidence: src/b.ts:9 keeps the handle",
    ])
      expect(text).toContain(fact);
    expect(text.length).toBeLessThanOrEqual(2000);
    // Each section that was cut names the tool call that returns the rest.
    expect(text).toMatch(/rescue_history \{"section":"decisions","cursor":"\d+"\}/);
    expect(text).toContain('rescue_history {"section":"attempts","cursor":"0"}');
    expect(text).toContain('rescue_history {"section":"ci","cursor":"0"}');
  });
});

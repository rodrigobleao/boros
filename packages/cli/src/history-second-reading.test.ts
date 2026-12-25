import { describe, expect, it } from "vitest";
import { historyLines } from "./history.ts";
import { COMMIT, CONSUMED, listed, USAGE } from "./testing/stored-events.ts";

const WHEN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z {2}/;
const route = { runtime: "codex", model: "reader" };
const findings = [
  { path: "src/a.ts", line: 3, problem: "It rounds\ntoo soon.", evidence: "5.03" },
  { path: "src/b.ts", problem: "It is never called.", evidence: "No caller." },
];
const reported = (report: object) => ({ type: "DefectsReported", report });
const recorded = (verdict: object) => ({ type: "SecondReadingRecorded", verdict });

describe("what the history of a stream says of the second reading of its change", () => {
  it.each([
    [
      "that it was asked, of which commit and tier, and of whom",
      { type: "SecondReadingAsked", head: COMMIT, tier: "T3", route },
      "second reading asked of the change at 0123456789, tier T3, by codex reader",
    ],
    [
      "that it was put off, until when and why",
      {
        type: "SecondReadingPostponed",
        runtime: "codex",
        until: 1_700_003_600_000,
        why: "no\nquota",
        usage: USAGE,
      },
      `second reading postponed, codex until 2023-11-14T23:13:20.000Z: no quota${CONSUMED}`,
    ],
    [
      "that it found no defect",
      { ...recorded({ kind: "no_defect_found" }), usage: USAGE },
      `second reading found no defect${CONSUMED}`,
    ],
    [
      "each defect that it found, and where",
      { ...recorded({ kind: "defects_found", findings }), usage: USAGE },
      `second reading found defects: src/a.ts:3 It rounds too soon.; src/b.ts It is never called.${CONSUMED}`,
    ],
    [
      "that it ended without a verdict, and why",
      recorded({ kind: "no_verdict", why: "It\ncrashed." }),
      "second reading ended without a verdict: It crashed.",
    ],
    [
      "that nobody was left to do it",
      recorded({ kind: "no_other_route" }),
      "no second reading: every route of the policy had reviewed the change",
    ],
    [
      "in which issue its defects are told",
      reported({ kind: "issue", place: { address: "https://forge.test/shop/issues/9", number: 9 } }),
      "defects told in the issue https://forge.test/shop/issues/9",
    ],
    [
      "which stream mends its defects",
      reported({ kind: "request", stream: "improve-mend-books-1" }),
      "defects to be mended by the stream improve-mend-books-1, which boros asked for itself",
    ],
    [
      "that its defects are told nowhere else, and why",
      reported({ kind: "nowhere" }),
      "defects told only here: boros opened no request to mend them, and the project has no `issues`",
    ],
    [
      "that its defects could not be told elsewhere, and why",
      reported({ kind: "failed", why: "The forge\nis away." }),
      "defects told only here, since telling them elsewhere failed: The forge is away.",
    ],
  ])("is %s", (_what, body, expected) => {
    const lines = historyLines(listed([body])).map((line) => line.replace(WHEN, ""));
    expect(lines).toEqual([expected]);
  });
});

import { WorkSummarySchema } from "@boros/application";
import { NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { summaryLines } from "./summary.ts";

const route = { runtime: "codex", model: "reader" };
const finding = {
  path: "src/a.ts",
  line: 3,
  problem: "It rounds\n\u001b[31mtoo\u001b[39m soon.",
  evidence: "5.03",
};
const elsewhere = { path: "src/b.ts", problem: "It is never called.", evidence: "No caller." };
const oneDefect = { kind: "defects_found", count: 1, findings: [finding] };
const byReader = "  books (Add books)  commit aaaaaaaaaa, tier T3, second reading by codex reader: ";

function linesOfSecondReading(told: object): string[] {
  const books = { stream: "books", intent: "Add books", commit: "a".repeat(40), tier: "T3", at: 1 };
  const found = WorkSummarySchema.parse({
    window: { since: 0, until: 2 },
    merged: [],
    stopped: [],
    aboveAutonomy: [],
    secondReadings: [{ ...books, ...told }],
    assumptions: [],
    checksThatChangedTheirMind: [],
    consumed: { usage: NO_USAGE, sessions: 0 },
  });
  const lines = summaryLines(found);
  const title = lines.indexOf("second readings of what reached the trunk:");
  return lines.slice(title + 1, lines.indexOf("taken for granted by the planners: nothing"));
}

describe("the second readings, as a person reads the summary", () => {
  it.each([
    [
      "that its verdict is waited for",
      { route, verdict: { kind: "waiting" } },
      [`${byReader}waiting for its verdict`],
    ],
    [
      "that it found no defect",
      { route, verdict: { kind: "no_defect_found" } },
      [`${byReader}no defect found`],
    ],
    [
      "how many defects it found, each on a line, with nothing that commands a terminal",
      { route, verdict: { kind: "defects_found", count: 2, findings: [finding, elsewhere] } },
      [
        `${byReader}2 defects found`,
        "    - src/a.ts:3 It rounds too soon.",
        "    - src/b.ts It is never called.",
      ],
    ],
    [
      "the issue that tells its defects",
      {
        route,
        verdict: oneDefect,
        defectsReport: { kind: "issue", place: { address: "https://forge.test/shop/issues/9", number: 9 } },
      },
      [
        `${byReader}1 defect found`,
        "    - src/a.ts:3 It rounds too soon.",
        "    defects told in the issue https://forge.test/shop/issues/9",
      ],
    ],
    [
      "the stream that mends its defects",
      { route, verdict: oneDefect, defectsReport: { kind: "request", stream: "improve-mend-books" } },
      [
        `${byReader}1 defect found`,
        "    - src/a.ts:3 It rounds too soon.",
        "    defects to be mended by the stream improve-mend-books, which boros asked for itself",
      ],
    ],
    [
      "that it ended without a verdict, and why on the same line",
      { route, verdict: { kind: "no_verdict", why: "It\ncrashed." } },
      [`${byReader}no verdict: It crashed.`],
    ],
    [
      "that nobody was left to read it, and names no reader",
      { verdict: { kind: "no_other_route" } },
      [
        "  books (Add books)  commit aaaaaaaaaa, tier T3: not read again: every route of the policy had reviewed the change",
      ],
    ],
  ])("say %s", (_what, told, expected) => {
    expect(linesOfSecondReading(told)).toEqual(expected);
  });
});

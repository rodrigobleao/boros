import { kindsOfKeysInText, MAX_GATE_DETAIL_CHARS, MAX_REMOTE_REFUSAL_DETAIL_CHARS } from "@boros/kernel";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  holdsPartOfPrintedKey,
  MARK_OF_PRINTED_KEY,
  TEXT_WITH_KEY,
  TEXT_WITH_MARK,
  writeTextsWithKeyAtCut,
} from "../../testing/printed-keys.ts";
import { cutDetailToReportLength, keepBeginningOfDetail } from "../carry-out-gates.ts";
import { cutToFirstLinesOfGate, MAX_FIRST_LINES_OF_GATE_CHARS } from "../gate-runner.ts";
import { shareDetailAmongRefusingChecks } from "../refusing-checks.ts";

const shareOfOne = (printed: string) =>
  shareDetailAmongRefusingChecks([{ name: "verify", heading: "It refused.", printed }], []);
const shareOfTwo = (printed: string) =>
  shareDetailAmongRefusingChecks(
    ["audit", "verify"].map((name) => ({ name, heading: `${name} refused.`, printed })),
    [],
  );
const cutRefusal = (detail: string) => {
  const outcome = cutDetailToReportLength({ kind: "failed", gate: "tests", detail });
  return outcome.kind === "passed" ? "" : outcome.detail;
};

describe.each([
  { cut: cutRefusal, maxChars: MAX_GATE_DETAIL_CHARS },
  { cut: keepBeginningOfDetail, maxChars: MAX_GATE_DETAIL_CHARS },
  { cut: cutToFirstLinesOfGate, maxChars: MAX_FIRST_LINES_OF_GATE_CHARS },
  { cut: shareOfOne, maxChars: MAX_REMOTE_REFUSAL_DETAIL_CHARS },
  { cut: shareOfTwo, maxChars: MAX_REMOTE_REFUSAL_DETAIL_CHARS / 2 },
])("what $cut.name keeps of a text that holds a key", ({ cut, maxChars }) => {
  it("has a mark in place of its line, and no part of a key that is where it is cut", () => {
    expect(cut(TEXT_WITH_KEY)).toContain(TEXT_WITH_MARK);
    for (const printed of writeTextsWithKeyAtCut(maxChars)) {
      expect(cut(printed)).toContain(MARK_OF_PRINTED_KEY);
      expect(holdsPartOfPrintedKey(cut(printed))).toBe(false);
    }
  });
});

describe("the detail of a gate that holds no key", () => {
  it("is what the gate printed, whatever it is, when it is no longer than a report", async () => {
    const printed = fc
      .array(fc.oneof(fc.string({ unit: "binary" }), fc.constantFrom("\n", "\r\n", "\r")))
      .map((pieces) => pieces.join("").slice(0, MAX_GATE_DETAIL_CHARS))
      .filter((text) => kindsOfKeysInText(text).length === 0);
    await fc.assert(
      fc.property(printed, (text) => {
        expect(cutRefusal(text)).toBe(text);
        expect(keepBeginningOfDetail(text)).toBe(text);
      }),
    );
  });
});

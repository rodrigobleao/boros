import { InstantSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { historyOfBodies, planned } from "../../testing/stored.ts";
import { summaryOf, WorkSummarySchema } from "../summary.ts";

const BEGINNING = InstantSchema.parse(0);
const FAR_AWAY = InstantSchema.parse(1_000_000);
const DAY_MS = 86_400_000;
const UNREAD = { kind: "unread" };

describe("what the summary says of the trunk after an entry", () => {
  const COMMIT = "c".repeat(40);
  const refusal = (detail: string) => ({ gate: "verify", detail });
  const entry = [
    [5_000, planned()],
    [5_000, { type: "StreamMerged", commit: COMMIT }],
  ] as const;
  const trunkReadBackAfterEntry = (...read: (readonly [number, unknown])[]) => {
    const summary = summaryOf(
      [historyOfBodies("good", [...entry, ...read])],
      BEGINNING,
      InstantSchema.parse(5_000),
    );
    return WorkSummarySchema.parse(JSON.parse(JSON.stringify(summary))).merged.map((each) => each.trunk);
  };

  it("is red only when refused twice, with the gate and detail of the second refusal", () => {
    const first = { type: "TrunkAskedAgain", ...refusal("1 test failed") };
    const second = { type: "TrunkFailed", ...refusal("2 tests failed") };
    expect(trunkReadBackAfterEntry([5_000, first], [5_000, second])).toEqual([
      { kind: "red", ...refusal("2 tests failed") },
    ]);
  });

  it("is unread, neither red nor green, while it was refused once and not answered again", () => {
    const first = { type: "TrunkAskedAgain", ...refusal("1 test failed") };
    expect(trunkReadBackAfterEntry([5_000, first])).toEqual([UNREAD]);
  });

  it("is green when the checks passed it, at once or after a refusal", () => {
    expect(trunkReadBackAfterEntry([5_000, { type: "TrunkPassed" }])).toEqual([{ kind: "green" }]);
    const first = { type: "TrunkAskedAgain", ...refusal("flaky") };
    expect(trunkReadBackAfterEntry([5_000, first], [5_000, { type: "TrunkPassed" }])).toEqual([
      { kind: "green" },
    ]);
  });

  it("says the earlier run that a green trunk stood on, and has no such field when its own checks ran", () => {
    const standsOn = { address: "https://forge.test/shop/runs/41", number: 41 };
    const trunkSaidAfterEntry = (passed: unknown) =>
      summaryOf([historyOfBodies("good", [...entry, [5_000, passed]])], BEGINNING, FAR_AWAY).merged[0]?.trunk;
    expect(trunkSaidAfterEntry({ type: "TrunkPassed", standsOn })).toStrictEqual({ kind: "green", standsOn });
    expect(trunkSaidAfterEntry({ type: "TrunkPassed" })).toStrictEqual({ kind: "green" });
    expect(trunkReadBackAfterEntry([5_000, { type: "TrunkPassed", standsOn }])).toStrictEqual([
      { kind: "green", standsOn },
    ]);
  });

  it("is unread, never green, when nothing was read or the question failed", () => {
    expect(trunkReadBackAfterEntry()).toEqual([UNREAD]);
    expect(
      trunkReadBackAfterEntry([5_000, { type: "TrunkUnread", why: "no check was started for it" }]),
    ).toEqual([UNREAD]);
  });

  it("is taken from a reading recorded after the window, which belongs to the entry", () => {
    const second = { type: "TrunkFailed", ...refusal("2 tests failed") };
    const read = trunkReadBackAfterEntry(
      [9_000, { type: "TrunkAskedAgain", ...refusal("no") }],
      [DAY_MS, second],
    );
    expect(read).toEqual([{ kind: "red", ...refusal("2 tests failed") }]);
  });

  it("is unread in a summary written before the trunk was read", () => {
    const written = { stream: "good", commit: COMMIT, at: 5_000 };
    const parsed = WorkSummarySchema.parse({ ...summaryOf([], BEGINNING, FAR_AWAY), merged: [written] });
    expect(parsed.merged).toEqual([{ ...written, trunk: UNREAD }]);
  });

  it("is green, on no earlier run, in a summary written before one could be named", () => {
    const written = { stream: "good", commit: COMMIT, trunk: { kind: "green" }, at: 5_000 };
    const parsed = WorkSummarySchema.parse({ ...summaryOf([], BEGINNING, FAR_AWAY), merged: [written] });
    expect(parsed.merged).toStrictEqual([written]);
  });
});

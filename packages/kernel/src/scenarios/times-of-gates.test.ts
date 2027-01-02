import { describe, expect, it } from "vitest";
import { TEST_POLICY } from "../testing/arbitraries.ts";
import {
  approved,
  checkingWholeChange,
  effectsOfTurn,
  ONE_STEP,
  passed,
  passedHere,
  passedHereWithEntryGatesNext,
  planned,
  ran,
  rebasedAs,
  refusedByGate,
  reviewing,
  start,
  tellUpToEntryGates,
  told,
} from "../testing/telling.ts";
import { commitNumber } from "../testing/walk.ts";

const times = [
  { gate: "install", tookMs: 2_100, limitMs: 300_000 },
  { gate: "tests", tookMs: 166_000, limitMs: 180_000 },
];
const REFUSAL = { gate: "tests", detail: "1 failed" };
const couldNotRun = { type: "ReportGates", ask: 0, outcome: { kind: "could_not_run", ...REFUSAL } };

function reportWithTimes(report: { readonly type: string; readonly outcome: object }) {
  return { ...report, outcome: { ...report.outcome, times } };
}

const verifying = told(TEST_POLICY, planned(TEST_POLICY, ONE_STEP), start, ran).after;
const reverifying = told(TEST_POLICY, reviewing(), approved, rebasedAs(commitNumber(9))).after;

describe.each([
  { purpose: "step", judged: verifying },
  { purpose: "integration", judged: reverifying },
  { purpose: "change", judged: checkingWholeChange() },
  { purpose: "entry", judged: tellUpToEntryGates() },
])("how long each command of a round for the $purpose took", ({ purpose, judged }) => {
  const doubted = told(TEST_POLICY, judged, refusedByGate).after;
  const endings = [
    { report: passed, from: judged, event: { type: "GatesPassed", purpose } },
    { report: refusedByGate, from: judged, event: { type: "GatesAskedAgain", purpose, ...REFUSAL } },
    { report: refusedByGate, from: doubted, event: { type: "GatesFailed", purpose, ...REFUSAL } },
    { report: couldNotRun, from: judged, event: { type: "GatesCouldNotRun", purpose, ...REFUSAL } },
  ];

  it.each(endings)(
    "goes from the report to $event.type, and changes nothing else",
    ({ report, from, event }) => {
      const bare = told(TEST_POLICY, from, report);
      const timed = told(TEST_POLICY, from, reportWithTimes(report));
      expect(bare.events[0]).toStrictEqual(event);
      expect(timed.events).toStrictEqual([{ ...event, times }, ...bare.events.slice(1)]);
      expect(timed.after).toStrictEqual(bare.after);
      expect(effectsOfTurn(timed)).toStrictEqual(effectsOfTurn(bare));
    },
  );
});

it("keeps how long the commands of a round took beside the word that the unheld gates are next too", () => {
  const bare = told(TEST_POLICY, reverifying, passedHereWithEntryGatesNext);
  const timed = told(TEST_POLICY, reverifying, { ...passedHereWithEntryGatesNext, times });
  expect(timed.events).toStrictEqual([
    { type: "ChecksAwaited", purpose: "integration", times },
    { type: "EntryGatesAwaited" },
  ]);
  expect(timed.after).toStrictEqual(bare.after);
  expect(effectsOfTurn(timed)).toStrictEqual(effectsOfTurn(bare));
});

describe.each([
  { purpose: "step", judged: verifying },
  { purpose: "integration", judged: reverifying },
])("a round for the $purpose whose checks at the remote are next", ({ purpose, judged }) => {
  it("keeps how long its commands took once, where the checks begin to be awaited", () => {
    const awaiting = told(TEST_POLICY, judged, { ...passedHere, times });
    expect(awaiting.events).toStrictEqual([{ type: "ChecksAwaited", purpose, times }]);
    expect(told(TEST_POLICY, awaiting.after, passed).events[0]).toStrictEqual({
      type: "GatesPassed",
      purpose,
    });
  });

  it("changes in nothing when they are not told", () => {
    const awaiting = told(TEST_POLICY, judged, { ...passedHere, times });
    const bare = told(TEST_POLICY, judged, passedHere);
    expect(bare.events).toStrictEqual([{ type: "ChecksAwaited", purpose }]);
    expect(awaiting.after).toStrictEqual(bare.after);
    expect(effectsOfTurn(awaiting)).toStrictEqual(effectsOfTurn(bare));
  });
});

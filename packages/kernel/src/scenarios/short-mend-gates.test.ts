import { describe, expect, it } from "vitest";
import { effectsAfter, effectsOf } from "../effects/effects.ts";
import { evolve } from "../evolve/evolve.ts";
import { StreamEventSchema } from "../state/events.ts";
import type { StreamState } from "../state/state.ts";
import { TEST_POLICY } from "../testing/arbitraries.ts";
import {
  approved,
  cancel,
  checkingWholeChange,
  ONE_STEP,
  passedHere,
  planned,
  ran,
  rebasedAs,
  resume,
  reviewing,
  SEALED,
  start,
  told,
} from "../testing/telling.ts";
import { commitNumber } from "../testing/walk.ts";

const LINES = [{ path: "src/price.ts", line: 3, wrong: "`round();` left out" }];
const refusal = { kind: "failed", gate: "mutation", detail: "1 went unnoticed." };
const refusedOverOneLine = {
  type: "ReportGates",
  ask: 0,
  outcome: { ...refusal, certain: true, unnoticedChanges: { kind: "lines", lines: LINES } },
};
const doubted = { type: "ReportGates", ask: 0, outcome: { ...refusal, certain: false } };

const inShortMend = told(TEST_POLICY, checkingWholeChange(), refusedOverOneLine).after;
const inFirstTry = planned(TEST_POLICY, ONE_STEP);

function effectsOfLast(state: StreamState, commands: readonly object[]) {
  const { before, events } = told(TEST_POLICY, state, ...commands);
  return effectsAfter(before, events).effects;
}

describe("the gates of a step", () => {
  it.each([
    ["when its run did its work", [start, ran]],
    ["when they are asked again after a refusal that is not certain", [start, ran, doubted]],
    ["when the stream is taken up again where it was stopped", [start, ran, cancel, resume]],
  ])("are told that a short mend is open, and with none open nothing of it, %s", (_when, commands) => {
    const asked = { kind: "RunGates", purpose: "step", ask: expect.any(Number) };
    expect(effectsOfLast(inShortMend, commands)).toStrictEqual([{ ...asked, mendOpen: true }]);
    expect(effectsOfLast(inFirstTry, commands)).toStrictEqual([asked]);
  });

  it("are told nothing of a mend that an earlier pass of them closed, when the remote sends the work back to them", () => {
    expect(effectsOfLast(inShortMend, [start, ran, passedHere, doubted])).toStrictEqual([
      { kind: "RunGates", purpose: "step", ask: expect.any(Number) },
    ]);
  });
});

it("the gates that follow a rebase are told of no mend, since a pass of theirs may not stand for a round at the remote", () => {
  const rebased = told(TEST_POLICY, reviewing(), approved, rebasedAs(commitNumber(9))).after;
  const opened = evolve(
    rebased,
    StreamEventSchema.parse({ type: "ShortMendOpened", commit: SEALED, lines: LINES }),
  );
  expect(opened).toMatchObject({ status: "reverifying", openMend: { lines: LINES } });
  expect(effectsOf(opened, StreamEventSchema.parse({ type: "StreamResumed" }))).toStrictEqual([
    { kind: "RunGates", purpose: "integration", ask: expect.any(Number) },
  ]);
});

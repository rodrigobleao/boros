import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { EndingOfLostStart } from "../../state/processes-ended.ts";
import {
  decideStartAfterLosses,
  LOSSES_IN_ROW_BEFORE_CLEAN_START,
  type StartOfRun,
} from "../start-after-losses.ts";

const KILLED: EndingOfLostStart = { kind: "signal", signal: "SIGKILL" };
const NOT_KNOWN: EndingOfLostStart = { kind: "not_known" };
const EXITED: EndingOfLostStart = { kind: "exit_code", exitCode: 1 };
const BY_BOROS: EndingOfLostStart = { kind: "ended_by_boros" };

const GOES_ON: StartOfRun = { kind: "goes_on", hasStartedClean: false };
const GOES_ON_FROM_CLEAN: StartOfRun = { kind: "goes_on", hasStartedClean: true };
const CLEAN: StartOfRun = { kind: "starts_clean" };
const AS_ASKED: StartOfRun = { kind: "as_asked" };

const startOf = (ofEarlierRuns: EndingOfLostStart[], ofThisRun: EndingOfLostStart[], isAskedToGoOn = false) =>
  decideStartAfterLosses({ ofEarlierRuns, ofThisRun }, isAskedToGoOn);

const anyEnding = fc.constantFrom(KILLED, NOT_KNOWN, EXITED, BY_BOROS);

describe("how a run starts, given the losses of its step in a row", () => {
  it("is clean after the third, and the next loss counts as the first again", () => {
    expect(LOSSES_IN_ROW_BEFORE_CLEAN_START).toBe(3);
    const startsAfter = [0, 1, 2, 3, 4, 5, 6, 7].map((losses) => startOf([], Array(losses).fill(KILLED)));
    expect(startsAfter).toEqual([
      AS_ASKED,
      GOES_ON,
      GOES_ON,
      CLEAN,
      GOES_ON_FROM_CLEAN,
      GOES_ON_FROM_CLEAN,
      CLEAN,
      GOES_ON_FROM_CLEAN,
    ]);
  });

  it.each([
    ["every start was ended by boros", [BY_BOROS, BY_BOROS, BY_BOROS], GOES_ON],
    ["boros ended one among two losses", [KILLED, BY_BOROS, EXITED], GOES_ON],
    ["the third loss came after one that boros ended", [KILLED, BY_BOROS, EXITED, NOT_KNOWN], CLEAN],
    ["boros ended the clean start", [KILLED, EXITED, NOT_KNOWN, BY_BOROS], GOES_ON_FROM_CLEAN],
  ])("counts no start that boros ended: %s", (_when, endings, start) => {
    expect(startOf([], endings)).toEqual(start);
  });

  it("is as asked when its own job was never lost, unless it is asked to go on or three were lost before it", () => {
    expect(startOf([KILLED], [])).toEqual(AS_ASKED);
    expect(startOf([KILLED], [], true)).toEqual(GOES_ON);
    expect(startOf([], [], true)).toEqual(AS_ASKED);
    expect(startOf([KILLED, KILLED, KILLED], [])).toEqual(CLEAN);
    expect(startOf([KILLED, KILLED, KILLED], [], true)).toEqual(CLEAN);
    expect(startOf([KILLED, KILLED], [KILLED])).toEqual(CLEAN);
    expect(startOf([KILLED, KILLED, KILLED], [KILLED])).toEqual(GOES_ON_FROM_CLEAN);
  });

  it("throws no work away but after three losses that no clean start parts, however the losses are split over runs", async () => {
    await fc.assert(
      fc.property(fc.array(anyEnding, { maxLength: 12 }), fc.nat({ max: 12 }), (endings, split) => {
        let sinceClean = 0;
        let hasStartedClean = false;
        for (const [index, ending] of endings.entries()) {
          if (ending !== BY_BOROS) sinceClean += 1;
          const lost = endings.slice(0, index + 1);
          const ofEarlierRuns = lost.slice(0, Math.min(split, index));
          const start = startOf(ofEarlierRuns, lost.slice(ofEarlierRuns.length));
          if (sinceClean === 3) {
            expect(start).toEqual(CLEAN);
            sinceClean = 0;
            hasStartedClean = true;
          } else expect(start).toEqual({ kind: "goes_on", hasStartedClean });
        }
      }),
    );
  });
});

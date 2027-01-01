import { describe, expect, it } from "vitest";
import type { StoredEvent } from "../../ports.ts";
import {
  type At,
  askedAgain,
  awaited,
  cancelled,
  couldNotRun,
  gatesFailed,
  gatesPassed,
  ON_TOP,
  PUT_ON_TOP_AT_ZERO,
  type Purpose,
  ranAt,
  resumed,
  retryOfWholeChange,
  SEALED,
  SEALED_AT_ZERO,
  SENT_LATER,
  sent,
  streamOf,
  UP_TO_GATES_OF_STEP,
} from "../../testing/remote-rounds-told.ts";
import { historyOfBodies, planned } from "../../testing/stored.ts";
import { reportOf } from "../report.ts";

const roundsIn = (...histories: readonly StoredEvent[][]) => reportOf(histories).roundsOfRemoteChecks;

describe("the rounds of remote checks, in the report", () => {
  it.each<{ purpose: Purpose; before: readonly At[] }>([
    { purpose: "step", before: UP_TO_GATES_OF_STEP },
    { purpose: "change", before: SEALED_AT_ZERO },
    { purpose: "integration", before: PUT_ON_TOP_AT_ZERO },
  ])("tell the wait to be sent from the time at the forge, for $purpose", ({ purpose, before }) => {
    const history = streamOf(
      "books",
      ...before,
      [1_000, awaited(purpose)],
      [6_000, sent(purpose, "round-1")],
      [36_000, gatesPassed(purpose)],
    );
    expect(roundsIn(history)).toEqual({ sent: 1, medianMsToBeSent: 5_000, medianMsAtForge: 30_000 });
  });

  it.each([gatesFailed, askedAgain, couldNotRun])("are ended by any word of the gates (%#)", (ending) => {
    const history = streamOf(
      "books",
      ...SEALED_AT_ZERO,
      [1_000, awaited("change")],
      [2_000, sent("change", "round-1")],
      [9_000, ending("change")],
    );
    expect(roundsIn(history)).toEqual({ sent: 1, medianMsToBeSent: 1_000, medianMsAtForge: 7_000 });
  });

  it("give the median of every round of every stream, one that waited and one sent at once", () => {
    const books = streamOf(
      "books",
      ...UP_TO_GATES_OF_STEP,
      [1_000, awaited("step")],
      [1_000, sent("step", "round-1")],
      [3_000, gatesPassed("step")],
      [3_000, { type: "StepSealed", step: 0, commit: SEALED }],
      [4_000, awaited("change")],
      [64_000, sent("change", "round-2")],
      [74_000, gatesPassed("change")],
    );
    const maps = streamOf(
      "maps",
      ...SEALED_AT_ZERO,
      [1_000, awaited("change")],
      [9_000, sent("change", "round-3")],
      [109_000, gatesPassed("change")],
    );
    expect(roundsIn(books)).toEqual({ sent: 2, medianMsToBeSent: 30_000, medianMsAtForge: 6_000 });
    expect(roundsIn(books, maps)).toEqual({ sent: 3, medianMsToBeSent: 8_000, medianMsAtForge: 10_000 });
  });

  it("count a round asked again after a doubt as one more, asked when the doubt was told", () => {
    const history = streamOf(
      "books",
      ...SEALED_AT_ZERO,
      [1_000, awaited("change")],
      [2_000, sent("change", "round-1")],
      [12_000, askedAgain("change")],
      [15_000, sent("change", "round-2")],
      [45_000, gatesPassed("change")],
    );
    expect(roundsIn(history)).toEqual({ sent: 2, medianMsToBeSent: 2_000, medianMsAtForge: 20_000 });
  });

  it("leave out of the wait what the gates of this machine took after a doubt about a step", () => {
    const history = streamOf(
      "books",
      ...UP_TO_GATES_OF_STEP,
      [1_000, awaited("step")],
      [2_000, sent("step", "round-1")],
      [12_000, askedAgain("step")],
      [500_000, awaited("step")],
      [503_000, sent("step", "round-2")],
      [533_000, gatesPassed("step")],
    );
    expect(roundsIn(history)).toEqual({ sent: 2, medianMsToBeSent: 2_000, medianMsAtForge: 20_000 });
  });

  it("take no event of the unheld gates that go on beside them for an ask or an end", () => {
    const history = streamOf(
      "books",
      ...PUT_ON_TOP_AT_ZERO,
      [1_000, awaited("integration")],
      [1_000, { type: "EntryGatesAwaited" }],
      [2_000, askedAgain("entry")],
      [5_000, sent("integration", "round-1", ON_TOP)],
      [7_000, askedAgain("entry")],
      [9_000, gatesPassed("entry")],
      [25_000, gatesPassed("integration")],
    );
    expect(roundsIn(history)).toEqual({ sent: 1, medianMsToBeSent: 4_000, medianMsAtForge: 20_000 });
  });

  it("give no time at the forge to a round that the unheld gates cut short, whatever is judged after it", () => {
    const history = streamOf(
      "books",
      ...PUT_ON_TOP_AT_ZERO,
      [1_000, awaited("integration")],
      [1_000, { type: "EntryGatesAwaited" }],
      [5_000, sent("integration", "round-1", ON_TOP)],
      [7_000, gatesFailed("entry")],
      [7_000, retryOfWholeChange],
      ...ranAt(8_000, 2),
      [9_000, gatesPassed("step")],
      [9_000, { type: "StepSealed", step: 0, commit: SENT_LATER }],
      [9_000, { type: "ChangeAssessed", head: SENT_LATER, tier: "T0", because: "T0.", files: 1, lines: 4 }],
      [9_000, { type: "StreamRebased", head: ON_TOP }],
      [90_000, gatesFailed("integration")],
    );
    expect(roundsIn(history)).toEqual({
      sent: 1,
      medianMsToBeSent: 4_000,
      medianMsAtForge: undefined,
    });
  });

  it("count a round cut short by a cancel with its wait alone, and the one after it from when it was taken up", () => {
    const cutShort: At[] = [
      ...SEALED_AT_ZERO,
      [1_000, awaited("change")],
      [3_000, sent("change", "round-1")],
      [50_000, cancelled],
    ];
    const alone = { sent: 1, medianMsToBeSent: 2_000, medianMsAtForge: undefined };
    expect(roundsIn(streamOf("books", ...cutShort))).toEqual(alone);
    const takenUp: At[] = [...cutShort, [900_000, resumed]];
    expect(roundsIn(streamOf("books", ...takenUp, [905_000, gatesPassed("change")]))).toEqual(alone);
    expect(
      roundsIn(
        streamOf("books", ...takenUp, [904_000, sent("change", "round-2")], [934_000, gatesPassed("change")]),
      ),
    ).toEqual({ sent: 2, medianMsToBeSent: 3_000, medianMsAtForge: 30_000 });
  });

  it("count a round still at the forge as sent, with its wait and no time there", () => {
    const history = streamOf(
      "books",
      ...SEALED_AT_ZERO,
      [1_000, awaited("change")],
      [3_000, sent("change", "round-1")],
    );
    expect(roundsIn(history)).toStrictEqual({
      sent: 1,
      medianMsToBeSent: 2_000,
      medianMsAtForge: undefined,
    });
  });

  it("take a round sent with another commit after a restart for the same one, from its first sending", () => {
    const history = streamOf(
      "books",
      ...SEALED_AT_ZERO,
      [1_000, awaited("change")],
      [3_000, sent("change", "round-1")],
      [13_000, sent("change", "round-1", SENT_LATER)],
      [43_000, gatesPassed("change")],
    );
    expect(roundsIn(history)).toEqual({ sent: 1, medianMsToBeSent: 2_000, medianMsAtForge: 40_000 });
  });

  it("count a round told stuck that went on as the one it is, with its whole time at the forge", () => {
    const counts = { stuckJobs: ["verify"], jobsWaiting: 1, jobsRunning: 0 };
    const history = streamOf(
      "books",
      ...SEALED_AT_ZERO,
      [1_000, awaited("change")],
      [3_000, sent("change", "round-1")],
      [13_000, { ...sent("change", "round-1"), type: "ChecksToldStuck", ...counts }],
      [23_000, { type: "StuckChecksWentOn", purpose: "change", round: "round-1" }],
      [43_000, gatesPassed("change")],
    );
    expect(roundsIn(history)).toEqual({ sent: 1, medianMsToBeSent: 2_000, medianMsAtForge: 40_000 });
  });

  it("count a round renewed after a refused trunk from its own sending, and leave its wait out", () => {
    const history = streamOf(
      "books",
      ...SEALED_AT_ZERO,
      [1_000, awaited("change")],
      [3_000, sent("change", "round-1")],
      [703_000, sent("change", "round-1-anew", SENT_LATER)],
      [713_000, sent("change", "round-1-anew", ON_TOP)],
      [733_000, gatesPassed("change")],
    );
    expect(roundsIn(history)).toEqual({ sent: 2, medianMsToBeSent: 2_000, medianMsAtForge: 30_000 });
  });

  it("count the round that a short mend put off from when the trunk asked for it", () => {
    const line = { path: "src/a.ts", line: 3, wrong: "the limit moved by one" };
    const unnoticedChanges = { kind: "lines", lines: [line] };
    const history = streamOf(
      "books",
      ...SEALED_AT_ZERO,
      [1_000, awaited("change")],
      [2_000, sent("change", "round-1")],
      [12_000, { ...gatesFailed("change"), unnoticedChanges }],
      [12_000, { type: "ShortMendOpened", commit: SEALED, lines: [line] }],
      [12_000, retryOfWholeChange],
      ...ranAt(20_000, 2),
      [21_000, { type: "MendWent", way: { kind: "short" } }],
      [21_000, gatesPassed("step")],
      [21_000, { type: "StepSealed", step: 0, commit: SENT_LATER }],
      [21_000, { type: "ChangeAssessed", head: SENT_LATER, tier: "T0", because: "T0.", files: 1, lines: 4 }],
      [30_000, { type: "OwedRoundAwaited" }],
      [33_000, sent("change", "round-2", SENT_LATER)],
      [63_000, gatesPassed("change")],
    );
    expect(roundsIn(history)).toEqual({ sent: 2, medianMsToBeSent: 2_000, medianMsAtForge: 20_000 });
  });

  it("leave out a round that was never said to be sent, beside one that was", () => {
    const history = streamOf(
      "books",
      ...UP_TO_GATES_OF_STEP,
      [1_000, awaited("step")],
      [99_000, gatesPassed("step")],
      [99_000, { type: "StepSealed", step: 0, commit: SEALED }],
      [100_000, awaited("change")],
      [104_000, sent("change", "round-1")],
      [124_000, gatesPassed("change")],
    );
    expect(roundsIn(history)).toEqual({ sent: 1, medianMsToBeSent: 4_000, medianMsAtForge: 20_000 });
  });

  it("give no time below zero when the clock of the machine was set back meanwhile", () => {
    const history = streamOf(
      "books",
      ...SEALED_AT_ZERO,
      [9_000, awaited("change")],
      [8_000, sent("change", "round-1")],
      [7_000, gatesPassed("change")],
    );
    expect(roundsIn(history)).toEqual({ sent: 1, medianMsToBeSent: 0, medianMsAtForge: 0 });
  });

  it("read nothing from a sending that its log cannot follow with", () => {
    expect(
      roundsIn(
        historyOfBodies("books", [
          [0, planned()],
          [1, sent("step", "round-1")],
        ]),
      ),
    ).toBeUndefined();
  });
});

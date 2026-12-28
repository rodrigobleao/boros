import { describe, expect, it } from "vitest";
import { listed } from "../../testing/stored-events.ts";
import { historyLines } from "../history.ts";

const byTheRun = { type: "ProcessesEnded", work: "run", effect: "effect-3" };
const byGates = { type: "ProcessesEnded", work: "gates", effect: "effect-7-setup" };

describe("the line of the history for processes that outlived the work that started them", () => {
  it("says how many were ended, whether a run or a round of gates left them, and which, for one and for several", () => {
    const history = listed([
      { ...byTheRun, count: 1 },
      { ...byTheRun, count: 2 },
      { ...byGates, count: 1 },
      { ...byGates, count: 14 },
    ]);
    expect(historyLines(history)).toEqual([
      "2023-11-14T22:14:20.000Z  1 process left by the run effect-3 was ended",
      "2023-11-14T22:15:20.000Z  2 processes left by the run effect-3 were ended",
      "2023-11-14T22:16:20.000Z  1 process left by the round of gates effect-7-setup was ended",
      "2023-11-14T22:17:20.000Z  14 processes left by the round of gates effect-7-setup were ended",
    ]);
  });
});

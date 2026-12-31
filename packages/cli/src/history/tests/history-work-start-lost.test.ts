import { describe, expect, it } from "vitest";
import { listed } from "../../testing/stored-events.ts";
import { historyLines } from "../history.ts";

const lost = {
  type: "WorkStartLost",
  work: "run",
  effect: "effect-3",
  ending: { kind: "exit_code", exitCode: 1 },
};
const lastAliveAt = Date.parse("2023-11-14T22:13:05.000Z");
const ranForMs = 57 * 60_000 + 4_000;
const outputEnd = "The session could not go on.";

const LOST = "2023-11-14T22:14:20.000Z  a start of the run effect-3 was lost: ";
const LOST_WITH_CODE = `${LOST}its process ended with the exit code 1`;

const linesOf = (facts: object) => historyLines(listed([{ ...lost, ...facts }]));

describe("the line of the history for a start that was lost", () => {
  it.each([
    [{ kind: "exit_code", exitCode: 0 }, "its process ended with the exit code 0"],
    [{ kind: "exit_code", exitCode: 137 }, "its process ended with the exit code 137"],
    [{ kind: "signal", signal: "SIGKILL" }, "its process was ended by the signal SIGKILL"],
    [{ kind: "ended_by_boros" }, "boros ended its process"],
    [{ kind: "not_known" }, "boros does not know how its process ended"],
  ])("says how its process ended, alone and with every other fact: %j", (ending, words) => {
    expect(linesOf({ ending })).toEqual([`${LOST}${words}`]);
    expect(linesOf({ ending, lastAliveAt, ranForMs, outputEnd })).toEqual([
      `${LOST}${words}, last alive at 2023-11-14T22:13:05.000Z, had run for 57m 4s, the end of what it printed: The session could not go on.`,
    ]);
  });

  it("says that it was a round of gates", () => {
    expect(linesOf({ work: "gates", effect: "effect-7-setup" })).toEqual([
      "2023-11-14T22:14:20.000Z  a start of the round of gates effect-7-setup was lost: its process ended with the exit code 1",
    ]);
  });

  it.each([
    [{ lastAliveAt }, "last alive at 2023-11-14T22:13:05.000Z"],
    [{ ranForMs }, "had run for 57m 4s"],
    [{ outputEnd }, "the end of what it printed: The session could not go on."],
  ])("says each other fact when it is the only one known: %j", (fact, words) => {
    expect(linesOf(fact)).toEqual([`${LOST_WITH_CODE}, ${words}`]);
  });

  it.each([
    [1, "less than 1s"],
    [999, "less than 1s"],
    [1_000, "1s"],
  ])("never says that it ran for no time: %i ms", (ran, words) => {
    expect(linesOf({ ranForMs: ran })).toEqual([`${LOST_WITH_CODE}, had run for ${words}`]);
  });

  it("puts what was printed on the one line, as text that cannot command a terminal", () => {
    const printed = "one\n\u001b[31mtwo\u001b[0m\r\n\tthree\u001b]0;title\u0007\u0007\u001b[2J four\n";
    expect(linesOf({ outputEnd: printed })).toEqual([
      `${LOST_WITH_CODE}, the end of what it printed: one two three four`,
    ]);
  });

  it("says nothing of what was printed when nothing of it can be seen", () => {
    expect(linesOf({ outputEnd: "\n\u001b[0m \t\n" })).toEqual([LOST_WITH_CODE]);
  });

  it("does not put itself between a stop and the parking that ends it", () => {
    const told = [
      { type: "StreamStopping", why: "Dropped." },
      lost,
      { type: "StreamParked", reason: "cancelled", detail: "Dropped." },
    ];
    expect(historyLines(listed(told)).at(-1)).toBe(
      "2023-11-14T22:16:20.000Z  stream parked, cancelled: Dropped.",
    );
  });
});

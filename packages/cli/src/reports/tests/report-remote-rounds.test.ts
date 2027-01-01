import { reportOf } from "@boros/application";
import { expect, it } from "vitest";
import { reportLines } from "../../commands/commands.ts";
import { COMMIT, listed, USAGE } from "../../testing/stored-events.ts";

const ROUTE = { runtime: "claude", model: "model-a" };
const awaited = { type: "ChecksAwaited", purpose: "change" };
const sent = { type: "ChecksSent", purpose: "change", commit: COMMIT, round: "round-1" };
const passed = { type: "GatesPassed", purpose: "change" };
const urgencySaid = { type: "UrgencySaid" };

const sealedAndThen = (...bodies: object[]) =>
  reportOf([
    listed([
      { type: "StreamPlanned", intent: "Sell books", plan: [{ title: "Add it", instructions: "Write it." }] },
      { type: "RunStarted", step: 0, attempt: 1, route: ROUTE },
      { type: "RunSucceeded", step: 0, attempt: 1, usage: USAGE, summary: "It is there." },
      { type: "GatesPassed", purpose: "step" },
      { type: "StepSealed", step: 0, commit: COMMIT },
      ...bodies,
    ]),
  ]);
const isAboutRounds = (line: string) => line.startsWith("rounds ");
const roundLines = (...bodies: object[]) => reportLines(sealedAndThen(...bodies)).filter(isAboutRounds);

it("the report says how many rounds were sent, and tells their wait in boros from their time at the forge", () => {
  expect(roundLines(awaited, urgencySaid, sent, urgencySaid, urgencySaid, passed)).toEqual([
    "rounds    1 round of remote checks sent, median wait in boros to be sent 2m 0s, median time at the forge 3m 0s",
  ]);
});

it("the report says that no round is back from the forge yet, and gives no time of zero for it", () => {
  expect(roundLines(awaited, sent)).toEqual([
    "rounds    1 round of remote checks sent, median wait in boros to be sent 1m 0s, median time at the forge none yet",
  ]);
});

it("the report has no line about rounds when its log says of none that it was sent, and is the same otherwise", () => {
  expect(roundLines(awaited, passed)).toEqual([]);
  const withRound = reportLines(sealedAndThen(awaited, sent, passed));
  const { roundsOfRemoteChecks: _rounds, ...without } = sealedAndThen(awaited, sent, passed);
  expect(withRound.filter((line) => !isAboutRounds(line))).toEqual(reportLines(without));
});

import { describe, expect, it } from "vitest";
import { briefOf } from "../../briefs/brief.ts";
import { isCurrentTrunkNeeded } from "../../briefs/newer-trunk.ts";
import { gateRefusalBehindPark } from "../../gates/gate-refusal-behind-park.ts";
import { readJudgeOfRefusedChange, readWholeChangeRefusedOnceSealed } from "../../gates/refused-whole.ts";
import { stateOf } from "../../log/history.ts";
import {
  CHECKS_AWAITED_ON_TOP,
  LAST_GATES_AWAITED,
  logOfBodies,
  logWithBothRounds,
  PUT_ON_TOP,
  SAID_BY_CHECKS,
  SAID_BY_LAST_GATES,
} from "../../testing/both-rounds.ts";
import { testApplication } from "../../testing/fakes.ts";
import { stream } from "../../testing/requests.ts";
import { parked, steps } from "../../testing/stored.ts";
import { describeWhyRepaired } from "../analyst-brief.ts";
import { gatherWorkFromLog } from "../analyzed-work.ts";
import { listRoundsOfWork } from "../rounds.ts";

const BY_CHECKS = {
  refused: SAID_BY_CHECKS.refused,
  feedback: { kind: "broken_after_rebase", gate: "static", detail: "expected 2, got 3" },
  isAtRemote: true,
  told: "It is repaired because the trunk moved under it. The work of this request was done, checked and read. Then the trunk took other work and moved under it, and the work was put on top of the trunk as it is now, with no clash of lines. There the check static refused it. The end of what the check printed:\nexpected 2, got 3",
} as const;

const BY_LAST_GATES = {
  refused: SAID_BY_LAST_GATES.refused,
  feedback: { kind: "change_refused", gate: "sandbox", detail: "no sandbox held it" },
  isAtRemote: false,
  told: "It is repaired because a check refused it as a whole. Every step of this request was done and committed. Then the last gates before the trunk, which run on the machine of boros with no sandbox and are not among the checks of this step, judged the whole change, and the check sandbox refused it. The end of what the check printed:\nno sandbox held it",
} as const;

const WHOLE_CHANGE_TOLD = [
  "The steps of the whole change, each one done and committed:",
  "1. Add the model",
  "See the work of all of them with: git diff main...HEAD",
  "As far as boros can tell, the refusal names no line of the change that one of these steps wrote.",
  "You may mend the work of any step, and not only of the last one.",
].join("\n");

const TITLE_OF_RUN = "A run of step 1 (Add the model), attempt 1, by fake";
const TITLE_ON_TOP =
  "The committed change was put on top of the trunk, which had taken other work, so its commits have other names since";
const TITLE_OF_CHECKS =
  "The checks at the project's remote, asked of the whole change at the same time as the last gates before the trunk";
const TITLE_OF_LAST_GATES = "The last gates before the trunk, asked of the whole change";
const LAST_GATES_PASSED = "The last gates before the trunk passed the whole change.";

const roundsAfter = (...bodies: readonly object[]) =>
  listRoundsOfWork(logWithBothRounds(...bodies), { pathsOfLastSeals: "not_read", standing: new Set() });

describe.each([
  ["the checks at the remote refused first", [], BY_CHECKS],
  ["the checks at the remote refused after the last gates passed", [SAID_BY_LAST_GATES.passed], BY_CHECKS],
  ["the last gates refused first", [], BY_LAST_GATES],
  ["the last gates refused after the checks at the remote passed", [SAID_BY_CHECKS.passed], BY_LAST_GATES],
] as const)("a change that both judged at the same time, when %s", (_when, before, side) => {
  const { refused, feedback, isAtRemote, told } = side;
  const history = logWithBothRounds(...before, refused);

  it("is put on a newer trunk before the run that answers it only when the remote refused it", async () => {
    expect(stateOf(history)).toMatchObject({ feedback });
    const app = testApplication({});
    await app.store.transaction((tx) => tx.append(history));
    expect(await isCurrentTrunkNeeded(app, stream, { interrupted: false, feedback })).toBe(isAtRemote);
  });

  it("is told whole to the run that answers it, in the words of the side that refused it", () => {
    const refusedWhole = readWholeChangeRefusedOnceSealed({ trunk: "main" }, history);
    const judgeOfChange = readJudgeOfRefusedChange(history);
    expect(refusedWhole).toEqual({ trunk: "main", plan: steps });
    const { opening } = briefOf({
      intent: "Sell books",
      step: 0,
      steps: 1,
      title: "Add the model",
      instructions: "Write it.",
      gates: [],
      guidance: "Leave your changes uncommitted.\n",
      continues: { interrupted: false, feedback },
      refusedWhole,
      judgeOfChange,
    });
    expect(opening).toContain(`${told.slice(told.indexOf(". ") + 2)}\n${WHOLE_CHANGE_TOLD}`);
  });

  it("is told to an analyst in the words of the side that refused it", () => {
    const granted = { type: "StepRetryGranted", step: 0, attempt: 2, feedback };
    const work = gatherWorkFromLog(logWithBothRounds(...before, refused, granted), new Map());
    expect(work.repairedFor).toEqual(feedback);
    expect(work.repairedFor && describeWhyRepaired(work.repairedFor, work.judgeOfChange)).toBe(told);
    const ofSide = work.rounds.find(
      ({ title }) => title === (isAtRemote ? TITLE_OF_CHECKS : TITLE_OF_LAST_GATES),
    );
    expect(ofSide?.lines).toEqual([
      `The check ${feedback.gate} refused the work. What it printed is told below, with what is left.`,
    ]);
  });

  it("is told to a person with what the side that refused it printed, once the stream is parked", () => {
    const { gate, detail } = feedback;
    const over = parked(`The gate ${gate} failed.`);
    expect(gateRefusalBehindPark(logWithBothRounds(...before, refused, over))).toEqual({ gate, detail });
  });
});

it("needs no newer trunk for the run of a short mend, also when the stream was told to stop since", async () => {
  const lines = [{ path: "src/a.ts", line: 3, wrong: "`<=` for `<`" }];
  const { refused, feedback } = BY_CHECKS;
  const granted = { type: "StepRetryGranted", step: 0, attempt: 2, feedback };
  const history = logWithBothRounds(
    refused,
    { type: "ShortMendOpened", commit: "b".repeat(40), lines },
    granted,
    { type: "RunStarted", step: 0, attempt: 2, route: { runtime: "fake" } },
    { type: "StreamStopping", why: "Cancelled." },
  );
  expect(stateOf(history).status).toBe("stopping");
  const app = testApplication({});
  await app.store.transaction((tx) => tx.append(history));
  expect(await isCurrentTrunkNeeded(app, stream, { interrupted: false, feedback })).toBe(false);
});

describe("the rounds of a change that the checks and the last gates judge at the same time", () => {
  const sealed = {
    title: TITLE_OF_RUN,
    lines: [
      "At a cost of $0.00, it ended its work and said: Done.",
      "Every check passed.",
      `The step was committed as ${"a".repeat(40)}.`,
    ],
  };
  const onTop = { title: TITLE_ON_TOP, lines: [] };

  it("hold each pass, doubt and refusal under the side that gave it, when the last gates end first", () => {
    const { doubted, refused } = SAID_BY_CHECKS;
    expect(roundsAfter(SAID_BY_LAST_GATES.doubted, doubted, SAID_BY_LAST_GATES.passed, refused)).toEqual([
      sealed,
      onTop,
      {
        title: TITLE_OF_CHECKS,
        lines: [
          "The check static refused the work, and was asked again on the same work before that counted.",
          "The check static refused the work. The end of what it printed:\nexpected 2, got 3",
        ],
      },
      {
        title: TITLE_OF_LAST_GATES,
        lines: [
          "The check sandbox refused the work, and was asked again on the same work before that counted.",
          LAST_GATES_PASSED,
        ],
      },
    ]);
  });

  it("hold them so when the checks end first", () => {
    expect(roundsAfter(SAID_BY_CHECKS.passed, SAID_BY_LAST_GATES.refused).slice(2)).toEqual([
      { title: TITLE_OF_CHECKS, lines: ["Every check passed."] },
      {
        title: TITLE_OF_LAST_GATES,
        lines: ["The check sandbox refused the work. The end of what it printed:\nno sandbox held it"],
      },
    ]);
  });

  it.each([
    [
      {
        type: "ShortMendOpened",
        commit: "b".repeat(40),
        lines: [{ path: "src/a.ts", line: 3, wrong: "`<=` for `<`" }],
      },
      "No test noticed a wrong change at 1 line, few enough for tests alone to mend.",
    ],
    [
      { type: "MendWent", way: { kind: "whole", why: { kind: "not_alone" } } },
      "The refusal of the whole change is mended with every check again: another check did not pass either.",
    ],
  ])(
    "say how a refusal by the checks is mended under those checks, and not under the last gates",
    (event, line) => {
      expect(roundsAfter(SAID_BY_CHECKS.refused, event).slice(2)).toEqual([
        { title: TITLE_OF_CHECKS, lines: [expect.stringContaining("static refused the work"), line] },
        { title: TITLE_OF_LAST_GATES, lines: [] },
      ]);
    },
  );

  it("put what is said once the trunk moved again under the new place on top of it, and not under those checks", () => {
    const again = [{ type: "StreamRebased", head: "c".repeat(40) }, SAID_BY_CHECKS.doubted];
    expect(roundsAfter(...again).slice(2)).toEqual([
      { title: TITLE_OF_CHECKS, lines: [] },
      { title: TITLE_OF_LAST_GATES, lines: [] },
      {
        title: TITLE_ON_TOP,
        lines: [
          "The check static refused the work, and was asked again on the same work before that counted.",
        ],
      },
    ]);
  });

  it("are told as before when the last gates began once the checks had passed", () => {
    const oneAfterOther = [CHECKS_AWAITED_ON_TOP, SAID_BY_CHECKS.passed, LAST_GATES_AWAITED];
    const history = logOfBodies(...PUT_ON_TOP, ...oneAfterOther, SAID_BY_LAST_GATES.passed);
    expect(listRoundsOfWork(history, { pathsOfLastSeals: "not_read", standing: new Set() })).toEqual([
      sealed,
      { title: TITLE_ON_TOP, lines: ["Every check passed."] },
      { title: TITLE_OF_LAST_GATES, lines: [LAST_GATES_PASSED] },
    ]);
  });
});

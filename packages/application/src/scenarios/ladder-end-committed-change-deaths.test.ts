import { describe, expect, it } from "vitest";
import { stopStrays } from "../agent/work.ts";
import { runUntilIdle } from "../service/run.ts";
import {
  CALLS_FROM_THE_TRUNK_ON,
  CALLS_OF_A_REMOTE_PASS,
  CALLS_OF_A_REMOTE_REFUSAL,
  CALLS_OF_A_STEP,
  CALLS_THAT_LOOK_AT_THE_TRUNK,
} from "../testing/calls.ts";
import { sequentialIds } from "../testing/clocks.ts";
import {
  createProjectWhoseChecksRefuse,
  createProjectWhoseTrunkClashes,
} from "../testing/committed-change.ts";
import { callsIn, type Death, everyDeath, mortal } from "../testing/deaths.ts";
import { testApplication } from "../testing/fakes.ts";
import { requestsAtLadderEnd } from "../testing/ladder-end.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "../testing/requests.ts";

const WHY = "The page and the prices moved apart.";
const TRUNK_ORDERED = 1;
const STEPS_THAT_WROTE_REFUSED_LINES_ASKED = 1;
const PATHS_OF_SEALED_STEP_ASKED = 1;
const ANALYST_RUN = 1;
const PARK_TOLD = 1;
const TRUNK_READ_AFTER_ENTRY = 1;

const CALLS_OF_THE_ANALYST = PATHS_OF_SEALED_STEP_ASKED + ANALYST_RUN;
const CALLS_UNTIL_ANSWERED_ON_CLASH = CALLS_OF_A_STEP + TRUNK_ORDERED + CALLS_OF_THE_ANALYST;
const CALLS_UNTIL_ANSWERED_ON_REFUSAL =
  CALLS_OF_A_STEP + CALLS_OF_A_REMOTE_REFUSAL + STEPS_THAT_WROTE_REFUSED_LINES_ASKED + CALLS_OF_THE_ANALYST;

const LIVES = [
  {
    failure: "the trunk clashes with",
    projectThatAnswers: createProjectWhoseTrunkClashes,
    goOn: CALLS_UNTIL_ANSWERED_ON_CLASH + CALLS_OF_A_STEP + CALLS_FROM_THE_TRUNK_ON,
    stop: CALLS_UNTIL_ANSWERED_ON_CLASH + PARK_TOLD,
  },
  {
    failure: "the checks at the remote refuse",
    projectThatAnswers: createProjectWhoseChecksRefuse,
    goOn:
      CALLS_UNTIL_ANSWERED_ON_REFUSAL +
      CALLS_THAT_LOOK_AT_THE_TRUNK +
      CALLS_OF_A_STEP +
      CALLS_OF_A_REMOTE_PASS +
      CALLS_FROM_THE_TRUNK_ON +
      TRUNK_READ_AFTER_ENTRY,
    stop: CALLS_UNTIL_ANSWERED_ON_REFUSAL + PARK_TOLD,
  },
];

type Parts = ReturnType<typeof createProjectWhoseTrunkClashes>;

async function planned(parts: Parts): Promise<Parts> {
  await plan(testApplication({ ...parts, ids: sequentialIds("earlier") }), stream, oneStep);
  return parts;
}

async function dieAndGoOn(parts: Parts, death: Death) {
  const dying = mortal(testApplication({ ...parts, ids: sequentialIds("first") }), death);
  await Promise.race([runUntilIdle(dying.app), dying.died]);
  await dying.atRest();
  const survivor = testApplication({ ...parts, ids: sequentialIds("second") });
  await stopStrays(survivor);
  await runUntilIdle(survivor);
  const types = (await historyOf(survivor, stream)).map(({ body }) => body.type);
  return { survivor, ofAnalyst: types.filter((type) => type.startsWith("Analyst")) };
}

describe.each(LIVES)(
  "the process dying at any call, with a committed change that $failure when no try is left",
  ({ projectThatAnswers, goOn, stop }) => {
    const answering = (answer: string) => planned(projectThatAnswers(() => ({ answer, why: WHY })));

    it("dies at every call that the work makes, whichever the analyst answers: none is left out", async () => {
      const callsWhenAnswered = async (answer: string) =>
        callsIn(testApplication(await answering(answer)), runUntilIdle);
      expect([await callsWhenAnswered("go_on"), await callsWhenAnswered("stop")]).toEqual([goOn, stop]);
    });

    it.each(everyDeath(goOn))(
      "at call $atCall, $moment it took effect: a new process merges the change that goes on, after one question and one answer",
      async (death) => {
        const parts = await answering("go_on");
        const { survivor, ofAnalyst } = await dieAndGoOn(parts, death);
        expect((await statusOf(survivor, stream)).status).toBe("merged");
        expect(requestsAtLadderEnd(parts.world)).toHaveLength(1);
        expect(ofAnalyst).toEqual(["AnalystAskedAtLadderEnd", "AnalystSaidGoOnAtLadderEnd"]);
      },
    );

    it.each(everyDeath(stop))(
      "at call $atCall, $moment it took effect: a new process parks the change that is stopped, after one question and one answer",
      async (death) => {
        const parts = await answering("stop");
        const { survivor, ofAnalyst } = await dieAndGoOn(parts, death);
        expect(await statusOf(survivor, stream)).toMatchObject({
          status: "parked",
          reason: "attempts_exhausted",
          detail: WHY,
        });
        expect(requestsAtLadderEnd(parts.world)).toHaveLength(1);
        expect(ofAnalyst).toEqual(["AnalystAskedAtLadderEnd", "AnalystSaidStopAtLadderEnd"]);
      },
    );
  },
);

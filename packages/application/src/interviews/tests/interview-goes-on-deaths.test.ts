import { describe, expect, it } from "vitest";
import { stopStrays } from "../../agent/work.ts";
import {
  COMMAND,
  coveredAnswer,
  INTERVIEW,
  interviewToAsk,
  NOTHING_OPEN,
  uncoveredAnswer,
  whatIsOpenIn,
} from "../../testing/asked-interviews.ts";
import { sequentialIds } from "../../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../../testing/deaths.ts";
import { TEST_PROJECT, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { givenInterviewStage } from "../../testing/interviews.ts";
import { interviewIn, interviewNamed, runsOfInterviewsIn } from "../../testing/kept-interviews.ts";
import { answerInterview } from "../interview.ts";

const ASKED_NOW = interviewNamed("orders-again");

const TRUNK_READ = 1;
const GUIDE_FILES_READ = 2;
const RUNS = 2;
const FILES_OF_ANSWERS_READ = 2;
const CALLS = TRUNK_READ + GUIDE_FILES_READ + RUNS + FILES_OF_ANSWERS_READ;

const WAYS_TO_GO_ON = [
  {
    toAnswer: { kind: "correction", interview: ASKED_NOW, command: "Sell maps.", earlier: INTERVIEW },
    commandAsTyped: "Sell maps.",
  },
  {
    toAnswer: { kind: "next_stage", interview: ASKED_NOW, earlier: INTERVIEW },
    commandAsTyped: COMMAND,
  },
] as const;

async function interviewAnsweredBefore() {
  const asking = interviewToAsk();
  const stages = [givenInterviewStage(), givenInterviewStage({ name: "Orders by mail" })];
  asking.answerInTurn(coveredAnswer({ asks: "project", stages }));
  await asking.ask();
  asking.answerInTurn(uncoveredAnswer(), coveredAnswer());
  return asking;
}

describe.each(WAYS_TO_GO_ON)(
  "the process dying while a $toAnswer.kind is asked, refused and mended",
  ({ toAnswer, commandAsTyped }) => {
    const askIn = (app: TestApplication) => answerInterview(app, TEST_PROJECT, toAnswer);

    it("dies at every call that it makes outside", async () => {
      const { app } = await interviewAnsweredBefore();
      expect(await callsIn(app, askIn)).toBe(CALLS);
    });

    it.each(everyDeath(CALLS))(
      "at call $atCall, $moment it took effect: asked again it ends with one new answer, and the earlier one stays",
      async (death) => {
        const { app, asked, kept } = await interviewAnsweredBefore();
        const before = await kept();
        const dying = mortal(app, death);
        await Promise.race([askIn(dying.app), dying.died]);
        await dying.atRest();

        const { store, world, clock } = app;
        const survivor = testApplication({ store, world, clock, ids: sequentialIds("second") });
        expect(await stopStrays(survivor)).toBe(0);
        const outcome = await askIn(survivor);
        if (outcome.kind !== "answered") throw new Error(JSON.stringify(outcome));
        expect(outcome.answer).toMatchObject({
          commandAsTyped,
          goesOnFrom: { kind: toAnswer.kind, answer: INTERVIEW },
        });
        expect(outcome.answer.shown).toContain("in 2 runs\n");

        const runs = ["interview-orders-1", "interview-orders-again-1", "interview-orders-again-2"];
        expect(asked().map(({ run }) => run.id)).toEqual(runs);
        expect((await runsOfInterviewsIn(store)).map(({ run }) => run)).toEqual(runs);
        expect(await interviewIn(store, ASKED_NOW)).toMatchObject({
          kind: "readable",
          answer: outcome.answer,
        });
        expect(await askIn(survivor)).toEqual(outcome);
        expect(asked()).toHaveLength(runs.length);
        expect(await kept()).toEqual(before);
        expect(await whatIsOpenIn(app)).toEqual(NOTHING_OPEN);
      },
    );
  },
);

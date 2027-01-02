import { describe, expect, it } from "vitest";
import { stopStrays } from "../../agent/work.ts";
import {
  COMMAND,
  coveredAnswer,
  INTERVIEW,
  interviewToAsk,
  NOTHING_OPEN,
  SOURCE_FILE,
  uncoveredAnswer,
  whatIsOpenIn,
} from "../../testing/asked-interviews.ts";
import { sequentialIds } from "../../testing/clocks.ts";
import { callsIn, type Death, everyDeath, mortal } from "../../testing/deaths.ts";
import { TEST_PROJECT, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { runsOfInterviewsIn } from "../../testing/kept-interviews.ts";
import { until } from "../../testing/requests.ts";
import { answerInterview } from "../interview.ts";

const TRUNK_READ = 1;
const GUIDE_FILES_READ = 2;
const FIRST_RUN = 1;
const FILE_OF_FIRST_ANSWER_READ = 1;
const SECOND_RUN = 1;
const FILE_OF_SECOND_ANSWER_READ = 1;
const CALLS =
  TRUNK_READ +
  GUIDE_FILES_READ +
  FIRST_RUN +
  FILE_OF_FIRST_ANSWER_READ +
  SECOND_RUN +
  FILE_OF_SECOND_ANSWER_READ;

const askIn = (app: TestApplication) =>
  answerInterview(app, TEST_PROJECT, { kind: "command", interview: INTERVIEW, command: COMMAND });

const startAgain = ({ store, world, clock }: TestApplication) =>
  testApplication({ store, world, clock, ids: sequentialIds("second") });

describe("the process dying while an interview is asked, refused and mended", () => {
  it("dies at every call that it makes outside", async () => {
    const { app, answerInTurn } = interviewToAsk();
    answerInTurn(uncoveredAnswer(), coveredAnswer());
    expect(await callsIn(app, askIn)).toBe(CALLS);
  });

  it.each(everyDeath(CALLS))(
    "at call $atCall, $moment it took effect: asked again under its id it ends with one answer, each run started once",
    async (death: Death) => {
      const { app, asked, answerInTurn, kept } = interviewToAsk();
      answerInTurn(uncoveredAnswer(), coveredAnswer());
      const dying = mortal(app, death);
      await Promise.race([askIn(dying.app), dying.died]);
      await dying.atRest();

      const survivor = startAgain(app);
      expect(await stopStrays(survivor)).toBe(0);
      const outcome = await askIn(survivor);
      if (outcome.kind !== "answered") throw new Error(JSON.stringify(outcome));
      expect(outcome.answer.shown).toContain("in 2 runs\n");

      const runs = ["interview-orders-1", "interview-orders-2"];
      expect(asked().map(({ run }) => run.id)).toEqual(runs);
      expect((await runsOfInterviewsIn(app.store)).map(({ run }) => run)).toEqual(runs);
      expect(await kept()).toMatchObject({ kind: "readable", answer: outcome.answer });
      expect(await askIn(survivor)).toEqual(outcome);
      expect(await whatIsOpenIn(app)).toEqual(NOTHING_OPEN);
    },
  );
});

describe("a boros that starts while the run of an interview of a dead one goes on", () => {
  it("leaves that run alone, waits for it and pays for no other", async () => {
    const { app, asked } = interviewToAsk();
    const answered = Promise.withResolvers<object>();
    app.world.onInterview = () => answered.promise;
    void askIn(app);
    await until(() => asked().length === 1);

    const survivor = startAgain(app);
    expect(await stopStrays(survivor)).toBe(0);
    expect(app.world.stopped).toEqual([]);
    const again = askIn(survivor);
    answered.resolve(coveredAnswer());
    expect(await again).toMatchObject({ kind: "answered" });
    expect(asked()).toHaveLength(1);
  });

  it("names the commit that it checked the sources at, also when the trunk moved meanwhile", async () => {
    const { app, asked } = interviewToAsk();
    const dying = mortal(app, { atCall: TRUNK_READ + GUIDE_FILES_READ + FIRST_RUN, moment: "after" });
    await Promise.race([askIn(dying.app), dying.died]);
    await dying.atRest();
    const commitOfFirstBrief = app.world.trunk;
    app.world.memory.repository.land(SOURCE_FILE, "Nothing of it is left.\n");

    expect(app.world.trunk).not.toBe(commitOfFirstBrief);
    expect(await askIn(startAgain(app))).toMatchObject({
      kind: "answered",
      answer: { commitRead: app.world.trunk, checked: { pointsWithSourceNotFound: ["d1"] } },
    });
    expect(asked()).toHaveLength(1);
  });
});

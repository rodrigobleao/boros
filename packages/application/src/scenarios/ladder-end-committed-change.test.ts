import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../service/run.ts";
import {
  CLASHING_FILE,
  createProjectWhoseChecksRefuse,
  createProjectWhoseTrunkClashes,
  REFUSED_LINE,
} from "../testing/committed-change.ts";
import { type TestApplication, testApplication } from "../testing/fakes.ts";
import { requestsAtLadderEnd } from "../testing/ladder-end.ts";
import { historyOf, oneStep, plan, statusOf, stream, tell } from "../testing/requests.ts";

const WHY_ON = "Only a clash with the trunk is left.";
const WHY_STOP = "The trunk took the prices out, and the page is about them.";
const GO_ON = { answer: "go_on", why: WHY_ON };
const REPLAN = { answer: "replan", why: "The step asks for two things at once." };
const STOP = { answer: "stop", why: WHY_STOP };
const CLASH_TOLD = "the trunk took other work that changed the same lines";
const REFUSAL_TOLD = "the check mutation refused it";

const inTurn = (...answers: unknown[]) => {
  return () => answers.shift();
};

const FAILURES = [
  {
    failure: "clashes with the trunk",
    projectThatAnswers: createProjectWhoseTrunkClashes,
    feedback: { kind: "conflict", clashing: { count: 1, paths: [CLASHING_FILE] } },
    toldToAnalyst: CLASHING_FILE,
    toldToRun: CLASH_TOLD,
    wordsOfToday: "The stream changes the same lines as a commit that entered the trunk first.",
  },
  {
    failure: "is refused whole by the checks at the remote",
    projectThatAnswers: createProjectWhoseChecksRefuse,
    feedback: { kind: "change_refused", gate: "mutation", detail: `survived: ${REFUSED_LINE}` },
    toldToAnalyst: REFUSED_LINE,
    toldToRun: REFUSAL_TOLD,
    wordsOfToday: "The gate mutation refused the whole change once every step was committed.",
  },
];

async function workUntilIdle(parts: ReturnType<typeof createProjectWhoseTrunkClashes>) {
  const app = testApplication(parts);
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  return app;
}

async function readEventsFromQuestionOn(app: TestApplication) {
  const bodies = (await historyOf(app, stream)).map(({ body }) => body);
  return bodies.slice(bodies.findIndex(({ type }) => type === "AnalystAskedAtLadderEnd"));
}

const runsOf = (app: TestApplication) => app.world.requests.filter(({ purpose }) => purpose === "implement");

describe.each(FAILURES)(
  "a committed change that $failure, with no try left",
  ({ projectThatAnswers, feedback, toldToAnalyst, toldToRun, wordsOfToday }) => {
    it("is repaired with its attempts anew when its analyst says to go on, and merges", async () => {
      const app = await workUntilIdle(projectThatAnswers(inTurn(GO_ON)));
      expect((await statusOf(app, stream)).status).toBe("merged");
      const [question, answer, ...others] = await readEventsFromQuestionOn(app);
      expect(question).toMatchObject({ type: "AnalystAskedAtLadderEnd", step: 0, feedback });
      expect(answer).toMatchObject({ type: "AnalystSaidGoOnAtLadderEnd", why: WHY_ON });
      expect(others.map(({ type }) => type)).not.toContain("StreamParked");
      const [asked, ...askedAgain] = requestsAtLadderEnd(app.world);
      expect(asked?.brief.opening).toContain(toldToAnalyst);
      expect(askedAgain).toEqual([]);
      const [, repair, ...more] = runsOf(app);
      expect(more).toEqual([]);
      expect(repair).toMatchObject({ step: 0, attempt: 1 });
      expect(`${repair?.brief.opening}\n${repair?.brief.followUp}`).toContain(toldToRun);
    });

    it("is parked with the sentence of its analyst when that says stop, with nothing run after it", async () => {
      const app = await workUntilIdle(projectThatAnswers(inTurn(STOP)));
      expect(await statusOf(app, stream)).toMatchObject({
        status: "parked",
        reason: "attempts_exhausted",
        detail: WHY_STOP,
      });
      expect((await readEventsFromQuestionOn(app)).map(({ type }) => type)).toEqual([
        "AnalystAskedAtLadderEnd",
        "AnalystSaidStopAtLadderEnd",
        "StreamParked",
      ]);
      expect(runsOf(app)).toHaveLength(1);
      expect(app.world.notices).toMatchObject([{ ending: "parked", reason: "attempts_exhausted" }]);
      await tell(app, stream, { type: "ResumeStream" });
      await runUntilIdle(app);
      expect((await statusOf(app, stream)).status).toBe("merged");
    });

    it("is parked as today when its analyst asks only for a new plan, which there is nothing left to make", async () => {
      const app = await workUntilIdle(projectThatAnswers(inTurn(REPLAN)));
      expect(await statusOf(app, stream)).toMatchObject({
        status: "parked",
        reason: "attempts_exhausted",
        detail: wordsOfToday,
      });
      expect((await readEventsFromQuestionOn(app)).map(({ type }) => type)).toEqual([
        "AnalystAskedAtLadderEnd",
        "AnalystFailed",
        "StreamParked",
      ]);
      expect(app.world.requests.map(({ purpose }) => purpose)).not.toContain("replan");
    });
  },
);

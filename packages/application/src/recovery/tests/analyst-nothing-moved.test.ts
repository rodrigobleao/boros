import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../../service/run.ts";
import { testApplication } from "../../testing/fakes.ts";
import {
  failFirstRunPastForecast,
  mergeStreamThatGivesForecast,
  POLICY_WITH_ANALYST,
  requestsToAnalyst,
} from "../../testing/past-forecast.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "../../testing/requests.ts";
import { ANALYST_JSON_SCHEMA_WHEN_NOTHING_MOVED } from "../analyst-answer.ts";

const GO_ON = { answer: "go_on", forecastUsd: 90, why: "Only the tests are left." };
const REPLAN = { answer: "replan", why: "The step asks for two things at once." };
const END = { answer: "end", why: "The shop keeps no price to export." };
const REFUSED =
  "Nothing moved since the last answer of an analyst that was taken, or since the work was planned when there was none, so the work may not go on as it is planned.";

async function streamWhoseRunsSealNothing(answers?: unknown[]) {
  const app = testApplication({ policy: POLICY_WITH_ANALYST });
  await mergeStreamThatGivesForecast(app);
  if (answers !== undefined) app.world.onAnalyze = () => answers.shift();
  failFirstRunPastForecast(app.world);
  const failPastForecast = app.world.onRun;
  app.world.onRun = (request) =>
    request.instructions === "Create the book model."
      ? failPastForecast({ ...request, attempt: 1 })
      : { kind: "succeeded", summary: "done" };
  app.world.onReplan = () => ({
    steps: [{ title: "Add half of it", instructions: "Create half of the model." }],
    assumptions: [],
  });
  app.world.log.length = 0;
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  const bodies = (await historyOf(app, stream)).map(({ body }) => body);
  return { app, saidByAnalyst: bodies.filter(({ type }) => type.startsWith("AnalystSaid")), bodies };
}

describe("a stream that passed its forecast and whose runs sealed nothing", () => {
  it.each([
    ["planned again", REPLAN, "merged", "AnalystSaidReplan"],
    ["ended", END, "parked", "AnalystSaidEnd"],
  ])(
    "does not go on when its analyst says so, and is %s once it answers that",
    async (_what, taken, status, said) => {
      const { app, bodies, saidByAnalyst } = await streamWhoseRunsSealNothing([GO_ON, taken]);
      expect(bodies.filter(({ type }) => type === "AnalystFailed")).toMatchObject([{ why: REFUSED }]);
      expect(saidByAnalyst).toMatchObject([{ type: said, why: taken.why }]);
      expect((await statusOf(app, stream)).status).toBe(status);
      const runsOfFirstPlan = app.world.log.filter((line) => line.startsWith("run ")).length;
      expect(runsOfFirstPlan).toBe(status === "merged" ? 2 : 1);
    },
  );

  it("has its analyst told that nothing moved, offered no go on, and told why its go on was refused", async () => {
    const { app } = await streamWhoseRunsSealNothing([GO_ON, END]);
    const requests = requestsToAnalyst(app.world);
    expect(requests.map(({ answer }) => answer)).toEqual([
      ANALYST_JSON_SCHEMA_WHEN_NOTHING_MOVED,
      ANALYST_JSON_SCHEMA_WHEN_NOTHING_MOVED,
    ]);
    const [first, second] = requests.map(({ brief }) => brief.opening);
    expect(first).toContain("Nothing moved since the last answer of an analyst that was taken");
    expect(first).not.toContain("go_on");
    expect(second).toContain(`You were asked before, and gave no answer that could be used: ${REFUSED}`);
  });

  it("is ended by the analyst of these tests, which goes on only when that is offered", async () => {
    const { app, saidByAnalyst } = await streamWhoseRunsSealNothing();
    expect(saidByAnalyst).toMatchObject([{ type: "AnalystSaidEnd", why: "Nothing of the work moved." }]);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "ended_by_analyst" });
  });
});

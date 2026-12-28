import { MAX_SUMMARY_CHARS, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../service/run.ts";
import { type FakeEnding, TEST_POLICY, type TestApplication, testApplication } from "../testing/fakes.ts";
import { historyOf, plan, statusOf, stream, twoSteps } from "../testing/requests.ts";

const strongest = { runtime: "fake", model: "the-strongest" };

const EVERY_RUNG = PolicySchema.parse({
  ...TEST_POLICY,
  maxAttemptsPerStep: 3,
  routes: { ...TEST_POLICY.routes, diagnose: strongest, rescue: strongest, compete: [strongest] },
});

const WORDS = "Only the line `Refs #7` of the commit message is left.";
const AS_FIRST_ASKED = "Create the book model.";
const AS_PLANNED_AGAIN = "Keep the books in a file.";

const answering = (status: string, summary: string): FakeEnding => ({
  kind: "answered",
  answer: { status, summary },
});

async function streamWhoseFirstStepAnswers(ending: FakeEnding): Promise<TestApplication> {
  const app = testApplication({ policy: EVERY_RUNG });
  app.world.onRun = ({ instructions, attempt }) =>
    instructions === AS_FIRST_ASKED && attempt === 1 ? ending : { kind: "succeeded", summary: "done" };
  app.world.onReplan = () => ({
    steps: [{ title: "Add the model", instructions: AS_PLANNED_AGAIN }],
    assumptions: [],
  });
  await plan(app, stream, twoSteps);
  await runUntilIdle(app);
  return app;
}

const eventsOf = async (app: TestApplication) => (await historyOf(app, stream)).map(({ body }) => body);

describe("a run that answers that the only work left is outside what it may change", () => {
  it("spends no other attempt on its step: the next request is a new plan of what is left", async () => {
    const app = await streamWhoseFirstStepAnswers(answering("out_of_reach", WORDS));

    expect(app.world.requests.map(({ purpose, instructions }) => [purpose, instructions])).toEqual([
      ["implement", AS_FIRST_ASKED],
      ["replan", "Sell books"],
      ["implement", AS_PLANNED_AGAIN],
    ]);
    const events = await eventsOf(app);
    const beforeTheNewPlan = events.slice(
      0,
      events.findIndex(({ type }) => type === "StreamReplanned"),
    );
    expect(beforeTheNewPlan).toMatchObject([
      { type: "StreamPlanned" },
      { type: "RunStarted", step: 0, attempt: 1 },
      { type: "RunOutOfReach", step: 0, attempt: 1, why: WORDS },
      { type: "ReplanningStarted", step: 0, feedback: { kind: "out_of_reach", why: WORDS } },
    ]);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("has its words shown to the planner as what stopped the step", async () => {
    const app = await streamWhoseFirstStepAnswers(answering("out_of_reach", WORDS));

    const replan = app.world.requests.find(({ purpose }) => purpose === "replan");
    expect(replan?.brief.opening).toContain(
      `\n\nThe last attempt at this step said that the only work left in it is outside what a run may change: ${WORDS}\n`,
    );
  });
});

describe("a run that answers that it is blocked", () => {
  it("has failed, and its step is tried again by the same hands", async () => {
    const app = await streamWhoseFirstStepAnswers(answering("blocked", "The schema is missing."));

    expect((await eventsOf(app)).slice(0, 5)).toMatchObject([
      { type: "StreamPlanned" },
      { type: "RunStarted", step: 0, attempt: 1 },
      { type: "RunFailed", step: 0, attempt: 1, why: "The schema is missing." },
      { type: "StepRetryGranted" },
      { type: "RunStarted", step: 0, attempt: 2 },
    ]);
    expect(app.world.requests.map(({ purpose }) => purpose)).not.toContain("replan");
  });
});

describe("the summary of a run", () => {
  it.each([
    ["done", "RunSucceeded", "summary"],
    ["blocked", "RunFailed", "why"],
    ["out_of_reach", "RunOutOfReach", "why"],
  ])("is kept whole up to the limit and cut past it when the run answers %s", async (status, type, field) => {
    const keptOf = async (summary: string) => {
      const app = await streamWhoseFirstStepAnswers(answering(status, summary));
      return (await eventsOf(app)).find((event) => event.type === type);
    };
    const longest = "x".repeat(MAX_SUMMARY_CHARS);

    expect(await keptOf(longest)).toMatchObject({ [field]: longest });
    expect(await keptOf(`${longest}x`)).toMatchObject({
      [field]: `${"x".repeat(MAX_SUMMARY_CHARS - " [cut]".length)} [cut]`,
    });
  });
});

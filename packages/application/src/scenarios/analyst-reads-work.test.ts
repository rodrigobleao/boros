import { type Plan, PlanSchema, type Policy, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../service/run.ts";
import {
  FRAME_TOLD_TO_ANALYST,
  HOW_TO_ANSWER_TOLD_TO_ANALYST,
  ROUNDS_TITLE_TOLD_TO_ANALYST,
  WORK_IN_FOLDER_TOLD_TO_ANALYST,
} from "../testing/analyst-told.ts";
import { type FakeWorld, type TestApplication, testApplication } from "../testing/fakes.ts";
import {
  costOfNextRun,
  mergeStreamThatGivesForecast,
  POLICY_WITH_ANALYST,
  requestsToAnalyst,
} from "../testing/past-forecast.ts";
import { historyOf, plan, stream, twoSteps } from "../testing/requests.ts";

const threeSteps = PlanSchema.parse([
  ...twoSteps,
  { title: "Add the page", instructions: "Show the books." },
]);
const END = { answer: "end", why: "The shop keeps no price to export." };
const CENT_MICRO_USD = 10_000;
const DOLLAR_MICRO_USD = 1_000_000;
const NOTHING_OF_OTHERS =
  "Findings of a review that a later review closed: none.\nChecks that refused the work and pass now: none.";
const MOVED =
  "What moved since the last answer of an analyst that was taken, or since the work was planned when there was none:\nSteps that were done and committed:";
const WITH_REVIEWER = PolicySchema.parse({
  ...POLICY_WITH_ANALYST,
  routes: { ...POLICY_WITH_ANALYST.routes, review: { runtime: "other-family", model: "reader" } },
  review: { ...POLICY_WITH_ANALYST.review, fromTier: "T0" },
});

async function briefsOfAnalyst(
  script: (world: FakeWorld) => void,
  { steps, policy = POLICY_WITH_ANALYST }: { steps: Plan; policy?: Policy },
): Promise<{ app: TestApplication; briefs: string[]; commits: string[] }> {
  const app = testApplication({ policy });
  await mergeStreamThatGivesForecast(app);
  app.world.onAnalyze = () => END;
  script(app.world);
  app.world.requests.length = 0;
  await plan(app, stream, steps);
  await runUntilIdle(app);
  const commits = (await historyOf(app, stream)).flatMap(({ body }) =>
    body.type === "StepSealed" ? [body.commit] : [],
  );
  return { app, briefs: requestsToAnalyst(app.world).map(({ brief }) => brief.opening), commits };
}

describe("the whole brief of an analyst", () => {
  it("of a stream with a step sealed, one under way after a check refused it and one not started, tells all of it once", async () => {
    const { briefs, commits } = await briefsOfAnalyst(
      (world) => {
        world.onRun = ({ step }) => {
          costOfNextRun(world, step === 0 ? CENT_MICRO_USD : DOLLAR_MICRO_USD);
          return { kind: "succeeded", summary: step === 0 ? "The model is there." : "The endpoint answers." };
        };
        world.onGates = () =>
          world.requests.at(-1)?.step === 1
            ? { kind: "failed", gate: "tests", detail: "expected 2, got 3" }
            : { kind: "passed" };
      },
      { steps: threeSteps },
    );
    expect(briefs).toEqual([
      [
        FRAME_TOLD_TO_ANALYST,
        "The goal of the whole work:\nSell books",
        "The plan, with what each step asks:",
        "1. Add the model (done and committed)\nCreate the book model.",
        "2. Add the endpoint (under way)\nExpose the books.",
        "3. Add the page (not started)\nShow the books.",
        ROUNDS_TITLE_TOLD_TO_ANALYST,
        `1. A run of step 1 (Add the model), attempt 1, by fake\nAt a cost of $0.01, it ended its work and said: The model is there.\nEvery check passed.\nThe step was committed as ${commits[0]}, which changed 1 file:\n- src/stream-1.ts`,
        "2. A run of step 2 (Add the endpoint), attempt 1, by fake\nAt a cost of $1.00, it ended its work and said: The endpoint answers.\nThe check tests refused the work, and was asked again on the same work before that counted.\nThe check tests refused the work. What it printed is told below, with what is left.",
        "The work is at step 2 of 3. What is left: steps 2 to 3 of the plan.",
        "What still stands against the work is the last refusal of a check. The check tests refused the work. The end of what it printed:\nexpected 2, got 3",
        WORK_IN_FOLDER_TOLD_TO_ANALYST,
        "The work has spent $1.01. Its forecast was $0.03.",
        `${MOVED}\n- Step 1: Add the model\n${NOTHING_OF_OTHERS}`,
        ...HOW_TO_ANSWER_TOLD_TO_ANALYST,
      ].join("\n\n"),
    ]);
  });

  it("of a stream under repair after a review tells the findings that are open, and that only the repair is left", async () => {
    const { briefs, commits } = await briefsOfAnalyst(
      (world) => {
        world.onRun = ({ workspace: { path }, step }) => {
          if (step === 1) world.memory.write(path, "src/endpoint.ts", "GET /books\n");
          costOfNextRun(world, CENT_MICRO_USD);
          return { kind: "succeeded", summary: "It is done." };
        };
        world.onReview = () => {
          costOfNextRun(world, DOLLAR_MICRO_USD);
          const evidence = "Line 3 drops it.";
          return {
            verdict: "reject",
            findings: [{ path: "src/a.ts", line: 3, problem: "The price is lost.", evidence }],
          };
        };
      },
      { steps: twoSteps, policy: WITH_REVIEWER },
    );
    const DONE_AND_PASSED =
      "At a cost of $0.01, it ended its work and said: It is done.\nEvery check passed.\nThe step was committed as";
    expect(briefs).toEqual([
      [
        FRAME_TOLD_TO_ANALYST,
        "The goal of the whole work:\nSell books",
        "The plan, with what each step asks:",
        "1. Add the model (done and committed)\nCreate the book model.",
        "2. Add the endpoint (done and committed)\nExpose the books.",
        ROUNDS_TITLE_TOLD_TO_ANALYST,
        `1. A run of step 1 (Add the model), attempt 1, by fake\n${DONE_AND_PASSED} ${commits[0]}, which changed 1 file:\n- src/stream-1.ts`,
        `2. A run of step 2 (Add the endpoint), attempt 1, by fake\n${DONE_AND_PASSED} ${commits[1]}, which changed 2 files:\n- src/endpoint.ts\n- src/stream-1.ts`,
        "3. A review of the whole change\nAt a cost of $1.00, it found 1 problem, told below, with what is left.",
        "Every step is done and committed. What is left is the repair of the committed change. It is repaired because a review of the whole change found these problems, which are still open:\n1. src/a.ts:3: The price is lost.\n   What shows it: Line 3 drops it.",
        "The work has spent $1.02. Its forecast was $0.04.",
        `${MOVED}\n- Step 1: Add the model\n- Step 2: Add the endpoint\n${NOTHING_OF_OTHERS}`,
        ...HOW_TO_ANSWER_TOLD_TO_ANALYST,
      ].join("\n\n"),
    ]);
  });
});

function listRoundsTold(brief = ""): string[] {
  const [, told = ""] = brief.split(`${ROUNDS_TITLE_TOLD_TO_ANALYST}\n\n`);
  const [rounds = ""] = told.split("\n\nThe work is at step");
  return rounds.split("\n\n");
}

describe("the rounds of a stream whose step was diagnosed and planned again, and whose analyst answered before", () => {
  it("have the diagnosis, the new plan and the answer in their place, with the forecast and why of the answer", async () => {
    const goOn = { answer: "go_on", forecastUsd: 1.5, why: "Only the second half is left." };
    const answers = [goOn, END];
    const { briefs, commits } = await briefsOfAnalyst(
      (world) => {
        world.onRun = ({ instructions }) => {
          const isFirstPlan = instructions === "Create the book model.";
          costOfNextRun(world, isFirstPlan ? 0 : DOLLAR_MICRO_USD);
          return instructions === "Half."
            ? { kind: "succeeded", summary: "Half is there." }
            : { kind: "failed", why: isFirstPlan ? "It is too much." : "It does not build." };
        };
        world.onReplan = () => ({
          steps: [
            { title: "Add half", instructions: "Half." },
            { title: "Add the rest", instructions: "The rest." },
          ],
          assumptions: [],
        });
        world.onAnalyze = () => {
          costOfNextRun(world, 0);
          return answers.shift();
        };
      },
      { steps: PlanSchema.parse([twoSteps[0]]) },
    );
    expect(briefs).toHaveLength(2);
    const upToTheAnswer = [
      "1. A run of step 1 (Add the model), attempt 1, by fake\nAt a cost of $0.00, it stopped and said: It is too much.",
      "2. A run of step 1 (Add the model), attempt 2, by fake\nAt a cost of $0.00, it stopped and said: It is too much.",
      "3. A diagnosis of why step 1 (Add the model) does not pass\nAt a cost of $0.00, it answered.\nThe cause: The step asks for prices in cents and the model keeps them in dollars.\nWhat shows it: src/model.ts:12 multiplies by 100, and the test at src/model.test.ts:30 expects 5.02.\nThe advice: Keep the price in cents from the first line, and convert only where it is shown.",
      "4. A new plan of step 1 (Add the model) and of every step after it\nAt a cost of $0.00, it put these steps in their place:\n- Add half\n- Add the rest\nThe whole work was then forecast to cost $0.02.",
      `5. A run of step 1 (Add half), attempt 1, by fake\nAt a cost of $1.00, it ended its work and said: Half is there.\nEvery check passed.\nThe step was committed as ${commits[0]}, which changed 1 file:\n- src/stream-1.ts`,
    ];
    expect(listRoundsTold(briefs[0])).toEqual(upToTheAnswer);
    expect(briefs[0]).toContain("\n\n2. Add the rest (not started)\nThe rest.\n\n");
    expect(briefs[0]).not.toContain(WORK_IN_FOLDER_TOLD_TO_ANALYST);
    expect(listRoundsTold(briefs[1])).toEqual([
      ...upToTheAnswer,
      "6. An analyst, asked when the work had spent $1.00 and its forecast was $0.02\nAt a cost of $0.00, it had the work go on, with a new forecast of $1.50: Only the second half is left.",
      "7. A run of step 2 (Add the rest), attempt 1, by fake\nAt a cost of $1.00, it stopped and said: It does not build.",
    ]);
  });
});

const FILE_OF_EACH_STEP: Readonly<Record<string, string>> = {
  "Create the book model.": "src/model.ts",
  "Expose the books.": "src/endpoint.ts",
  "Show the books.": "src/page.ts",
  "Price the books.": "src/prices.ts",
  "Tidy the page.": "src/tidy.ts",
};
const fourSteps = PlanSchema.parse([
  ...threeSteps,
  { title: "Add the prices", instructions: "Price the books." },
]);
const stepsOfNewPlan = [
  { title: "Read the endpoint", instructions: "Say whether it is right." },
  { title: "Tidy the page", instructions: "Tidy the page." },
  { title: "Tell of it", instructions: "Write of it." },
];

const rejectsStepTwo = () => ({
  verdict: "reject" as const,
  findings: [{ path: "src/a.ts", problem: "A rule.", evidence: "AGENTS.md", stepAgainstRule: 2 }],
});

describe("a stream planned again after its review", () => {
  it("has the workspaces asked for the files of the steps that stayed, and not of those whose place was taken", async () => {
    const asked: number[] = [];
    const sealedAsks: number[] = [];
    const { briefs, commits } = await briefsOfAnalyst(
      (world) => {
        const { pathsChangedBySeal, seal } = world;
        world.seal = (project, streamSealed, label) => {
          sealedAsks.push(label.ask);
          return seal.call(world, project, streamSealed, label);
        };
        world.pathsChangedBySeal = (project, streamAsked, ask) => {
          asked.push(ask);
          return pathsChangedBySeal(project, streamAsked, ask);
        };
        world.onRun = ({ instructions }) => {
          const isOfNewPlan = instructions === "Expose them by name.";
          costOfNextRun(world, isOfNewPlan ? DOLLAR_MICRO_USD : CENT_MICRO_USD);
          return isOfNewPlan
            ? { kind: "failed", why: "It does not build." }
            : { kind: "succeeded", summary: "It is done." };
        };
        world.onReview = rejectsStepTwo;
        world.onReplan = () => ({
          steps: [{ title: "Expose by name", instructions: "Expose them by name." }],
          assumptions: [],
        });
      },
      { steps: twoSteps, policy: WITH_REVIEWER },
    );
    expect(sealedAsks).toHaveLength(2);
    expect(asked).toEqual(sealedAsks.slice(0, 1));
    const [first, second, third] = listRoundsTold(briefs[0]);
    expect(first).toContain(`committed as ${commits[0]}, which changed 1 file:\n- src/stream-1.ts`);
    expect(second).toContain(`committed as ${commits[1]}, and was repaired or planned again later.`);
    expect(third).toContain("it found 1 problem:\n- src/a.ts: A rule.");
  });

  it("tells no file of a new step that changed nothing, also once the next one is committed, and never those of the step whose place it took", async () => {
    const { briefs, commits } = await briefsOfAnalyst(
      (world) => {
        const written = "src/stream-1.ts";
        world.onRun = ({ instructions, workspace }) => {
          world.memory.remove(workspace.path, written);
          const file = FILE_OF_EACH_STEP[instructions];
          if (file !== undefined) world.memory.write(workspace.path, file, "written by its run\n");
          costOfNextRun(world, instructions === "Tidy the page." ? DOLLAR_MICRO_USD : CENT_MICRO_USD);
          return { kind: "succeeded", summary: "It is done." };
        };
        world.onReview = rejectsStepTwo;
        world.onReplan = () => ({ steps: stepsOfNewPlan, assumptions: [] });
      },
      { steps: fourSteps, policy: WITH_REVIEWER },
    );
    const rounds = listRoundsTold(briefs[0]).join("\n");
    expect(commits).toHaveLength(6);
    expect(rounds).toContain(`committed as ${commits[0]}, which changed 1 file:\n- src/model.ts`);
    expect(rounds).toContain(
      `committed as ${commits[4]}. The branch shows no file that this step alone changed.`,
    );
    expect(rounds).toContain(`committed as ${commits[5]}, which changed 1 file:\n- src/tidy.ts`);
    expect(rounds).not.toContain("- src/endpoint.ts");
  });
});

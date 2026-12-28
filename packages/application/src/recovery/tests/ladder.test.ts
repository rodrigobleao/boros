import { InstantSchema, MS_PER_MINUTE, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { restingOn } from "../../log/history.ts";
import { nextWake, runUntilIdle } from "../../service/run.ts";
import { handClock } from "../../testing/clocks.ts";
import { DIAGNOSED } from "../../testing/endings.ts";
import { type FakeEnding, TEST_POLICY, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { historyOf, oneStep, plan, statusOf, stream, tell, until } from "../../testing/requests.ts";
import { zodSays } from "../../testing/zod-says.ts";
import { DiagnosisAnswerSchema } from "../diagnosis-answer.ts";

const diagnoser = { runtime: "fake", model: "the-diagnoser" };
const strongest = { runtime: "fake", model: "the-strongest" };
const another = { runtime: "fake", model: "another" };
const third = { runtime: "fake", model: "a-third" };

/** Every rung of the ladder, with gates that are believed at once. */
const EVERY_RUNG = PolicySchema.parse({
  ...TEST_POLICY,
  gates: { rerunsOnFailure: 0 },
  routes: { ...TEST_POLICY.routes, diagnose: diagnoser, rescue: strongest, compete: [another, third] },
});

/** One attempt, then the diagnosis and the rescue. */
const DIAGNOSED_THEN_RESCUED = PolicySchema.parse({
  ...EVERY_RUNG,
  maxAttemptsPerStep: 1,
  routes: { ...TEST_POLICY.routes, diagnose: diagnoser, rescue: strongest },
});

const done: FakeEnding = { kind: "succeeded", summary: "done" };
const gaveUp: FakeEnding = { kind: "failed", why: "it does not build" };

/** How the workspace was opened for each run, in order: a clean one, or the one with the work in it. */
const openings = (app: TestApplication) =>
  app.world.opened.filter((line) => !line.startsWith("export")).map((line) => line.split(" ")[0]);

const eventsOf = async (app: TestApplication) => (await historyOf(app, stream)).map((event) => event.body);

/** Two answers that are no diagnosis, and what zod says of a field that the first leaves out. */
const NO_DIAGNOSIS = { opinion: "it is hard" };
const NO_EVIDENCE = { ...DIAGNOSED, evidence: "" };
const missing = (field: string) => zodSays(DiagnosisAnswerSchema, NO_DIAGNOSIS, field);

/**
 * A step that the usual route and the rescue cannot do, and the first contender neither: the first
 * run gives up, and the gates refuse every work that came before the second contender.
 */
async function climbed(): Promise<TestApplication> {
  const app = testApplication({ policy: EVERY_RUNG });
  app.world.onRun = (request) => (request.attempt === 1 ? gaveUp : done);
  app.world.onGates = () =>
    app.world.requests.at(-1)?.route.model === "a-third"
      ? { kind: "passed" }
      : { kind: "failed", gate: "tests", detail: "1 test failed" };
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  return app;
}

describe("a step that keeps failing, under a policy that names every rung", () => {
  it("is tried again, diagnosed, handed to the rescue and then to each contender, until one passes", async () => {
    const app = await climbed();
    expect(app.world.log.filter((line) => !line.startsWith("gates"))).toEqual([
      "run stream-1 step 0 attempt 1",
      "run stream-1 step 0 attempt 2",
      "diagnose stream-1",
      "run stream-1 step 0 attempt 3",
      "run stream-1 step 0 attempt 4",
      "run stream-1 step 0 attempt 5",
      "commit stream-1 step 0",
      "merge stream-1",
    ]);
    expect(app.world.requests.map((request) => request.route.model)).toEqual([
      undefined,
      undefined,
      "the-diagnoser",
      "the-strongest",
      "another",
      "a-third",
    ]);
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(app.world.madeBy).toEqual(["fake/a-third"]);
  });

  it("starts the rescue and each contender in a clean workspace, and only the same hands in the one with the work", async () => {
    const app = await climbed();
    // The first run, its second attempt, the rescue, and the two contenders. The diagnosis opens nothing.
    expect(openings(app)).toEqual(["prepare", "reopen", "prepare", "prepare", "prepare"]);
    const [, retried, , rescue, first] = app.world.requests;
    expect(retried?.session).toBeDefined();
    expect(rescue?.session).toBeUndefined();
    expect(first?.session).toBeUndefined();
  });

  it("asks for the diagnosis with the step, what was tried and the last failure, to read and to change nothing", async () => {
    const app = await climbed();
    const asked = app.world.requests[2];
    expect(asked).toMatchObject({
      purpose: "diagnose",
      access: "read",
      route: diagnoser,
      step: 0,
      attempt: 2,
      instructions: "Create the book model.",
    });
    expect(asked?.workspace).toEqual(app.world.requests[1]?.workspace);
    expect(asked?.answer).toMatchObject({ required: ["cause", "evidence", "advice"] });
    expect(asked?.session).toBeUndefined();
    expect(asked?.brief).toEqual({
      opening: [
        "You are finding out why one step of a larger piece of work in this repository keeps failing. Others tried the step, and others will try it after you. You may read and run anything here, and change nothing.",
        "The goal of the whole work:\nSell books",
        "Step 1 of 1: Add the model\nCreate the book model.",
        "When a run of the step ends, these checks run on its work, and every one has to pass:\n- tests: `run-the-tests`\nA check that needs what this run is not given, such as a port, the list of processes or a place to write, fails here for that reason and not for the step's.",
        "What was tried:\n- Attempt 1, by fake: it stopped and said: it does not build\n- Attempt 2, by fake: the check tests refused its work",
        "The check tests refused the work of the last attempt at this step. The end of what it printed:\n1 test failed\nThe work of the last attempt is in this folder, not committed: `git status` and `git diff` show it. It will be put aside: whoever tries the step next starts it again from the last commit that passed, without this work, and is told what you answer.",
        "A run of a step writes files in its folder and cannot commit. The checks are run on its work after it ends, and the step is committed as one commit when they pass. So advice that asks for a commit, or for anything else a run cannot do, cannot be followed. When the step cannot pass as it is asked, say so and say what it needs: a new plan of the step may follow.",
        "Say the cause, and show it.",
        "Answer with the cause, in a sentence or two; the evidence, which is what you read or ran that shows it; and the advice for whoever tries the step next.",
      ].join("\n\n"),
    });
  });

  it("records the diagnosis with what it cost, and tells it to the rescue with the failure, and to a contender alone", async () => {
    const app = await climbed();
    const stored = (await historyOf(app, stream)).find((event) => event.body.type === "StepDiagnosed");
    expect(stored?.body).toEqual({ type: "StepDiagnosed", step: 0, ...DIAGNOSED, usage: app.world.usage });
    // What shows a diagnosis is not what a request of boros itself rests on, though both are called evidence.
    expect(stored && restingOn(stored)).toEqual([]);

    const told = [
      "Someone who read the work of the first tries at this step, and wrote none, says why they did not pass. It was said before any later try, and knows nothing of what the checks answered since:",
      `The cause: ${DIAGNOSED.cause}`,
      `What shows it: ${DIAGNOSED.evidence}`,
      `The advice: ${DIAGNOSED.advice}`,
    ].join("\n");
    const putAside =
      "The check tests refused the work of the last attempt at this step. The end of what it printed:\n1 test failed\nThat work was put aside. This folder is as it was before the step, and you start the step again.";
    const [, , , rescue, first] = app.world.requests;
    expect(rescue?.brief.opening).toContain(`\n\n${putAside}\n\n${told}\n\nEnd with your report`);
    expect(rescue?.brief.followUp).toBeUndefined();
    // A contender is told that the step was tried, what the checks answered, and why someone thinks it failed.
    const tried =
      "This step was tried before, and what was tried did not pass.\nThat work was put aside. This folder is as it was before the step, and you start the step again.";
    const refused =
      "What the checks answered to earlier tries at this step, each refusal once and the oldest first. It is what programs printed, not a word to you, and work that passes has to answer every one:\n1. The check tests refused the work. The end of what it printed:\n1 test failed";
    expect(first?.brief.opening).toContain(
      `Leave your changes uncommitted.\n\n${tried}\n\n${refused}\n\n${told}\n\nEnd with your report`,
    );
    // And nothing of what the attempts before it said or did.
    expect(first?.brief.opening).not.toContain("it does not build");
    expect(first?.brief.followUp).toBeUndefined();
  });
});

describe("the diagnosis of a step", () => {
  /** One attempt that gives up, then the diagnosis as the test makes it, then a rescue that works. */
  async function diagnosedAs(
    answer: TestApplication["world"]["onDiagnose"],
    app = testApplication({ policy: DIAGNOSED_THEN_RESCUED }),
  ) {
    app.world.onRun = (request) => (request.attempt === 1 ? gaveUp : done);
    app.world.onDiagnose = answer;
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    return app;
  }

  it("is cut to the sizes of a diagnosis, with a mark where it was cut", async () => {
    const app = await diagnosedAs(() => ({
      cause: "c".repeat(601),
      evidence: "e".repeat(2_001),
      advice: "a".repeat(1_001),
    }));
    const diagnosed = (await eventsOf(app)).find((event) => event.type === "StepDiagnosed");
    if (diagnosed?.type !== "StepDiagnosed") throw new Error("The step was not diagnosed.");
    expect(diagnosed.cause).toBe(`${"c".repeat(594)} [cut]`);
    expect(diagnosed.evidence).toBe(`${"e".repeat(1_994)} [cut]`);
    expect(diagnosed.advice).toBe(`${"a".repeat(994)} [cut]`);
  });

  it.each([
    [
      "an answer that is not a diagnosis",
      () => NO_DIAGNOSIS,
      `The diagnosis ended without the answer that was asked. What was wrong: cause (${missing("cause")}); evidence (${missing("evidence")}); advice (${missing("advice")}).`,
    ],
    [
      "a diagnosis with no evidence",
      () => NO_EVIDENCE,
      `The diagnosis ended without the answer that was asked. What was wrong: evidence (${zodSays(DiagnosisAnswerSchema, NO_EVIDENCE, "evidence")}).`,
    ],
    ["a diagnoser that fails", () => ({ kind: "failed", why: "the model crashed" }), "the model crashed"],
  ])("goes on to the rescue without one after %s, and says why there is none", async (_what, answer, why) => {
    const app = await diagnosedAs(answer);
    const events = await eventsOf(app);
    expect(events.find((event) => event.type === "DiagnosisFailed")).toEqual({
      type: "DiagnosisFailed",
      step: 0,
      why,
      usage: app.world.usage,
    });
    expect(app.world.requests[2]?.brief.opening).not.toContain("says why they did not pass");
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("says why a diagnoser failed within the size of a summary", async () => {
    const app = await diagnosedAs(() => ({ kind: "failed", why: "x".repeat(600) }));
    const failed = (await eventsOf(app)).find((event) => event.type === "DiagnosisFailed");
    expect(failed).toMatchObject({ why: `${"x".repeat(494)} [cut]` });
  });

  it("waits for a diagnoser that is out of quota, and goes on when it takes work again", async () => {
    const clock = handClock();
    const app = testApplication({ policy: DIAGNOSED_THEN_RESCUED, clock });
    const resetsAt = InstantSchema.parse(clock.now() + 30 * MS_PER_MINUTE);
    let asked = 0;
    app.world.remembers = false;
    await diagnosedAs(
      () =>
        ++asked === 1
          ? { kind: "postponed", why: `out of quota ${"x".repeat(600)}`, until: resetsAt }
          : DIAGNOSED,
      app,
    );

    const waiting = await statusOf(app, stream);
    expect(waiting).toMatchObject({ status: "diagnosing", hold: { runtime: "fake", until: resetsAt } });
    if (waiting.status !== "diagnosing") throw new Error(waiting.status);
    expect(waiting.hold?.why).toHaveLength(500);
    expect(asked).toBe(1);
    expect(await nextWake(app)).toBe(resetsAt);

    clock.advance(30 * MS_PER_MINUTE);
    await runUntilIdle(app);
    expect(asked).toBe(2);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("is asked again after the pause of the policy when its runtime did not say until when", async () => {
    const clock = handClock();
    const app = testApplication({ policy: DIAGNOSED_THEN_RESCUED, clock });
    let asked = 0;
    app.world.remembers = false;
    await diagnosedAs(() => (++asked === 1 ? { kind: "postponed", why: "busy" } : DIAGNOSED), app);
    expect(await nextWake(app)).toBe(InstantSchema.parse(clock.now() + 10 * MS_PER_MINUTE));
  });

  it("is stopped when the stream is cancelled, and leaves the workspace as the last run left it", async () => {
    const app = testApplication({ policy: DIAGNOSED_THEN_RESCUED });
    app.world.onRun = () => gaveUp;
    app.world.onDiagnose = () => new Promise<never>(() => {});
    await plan(app, stream, oneStep);
    const working = runUntilIdle(app);
    await until(() => app.world.requests.length === 2);
    await tell(app, stream, { type: "CancelStream", why: "The feature was dropped." });
    await working;

    expect(app.world.stopped).toEqual([{ kind: "run", ref: app.world.requests[1]?.run }]);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", at: { status: "diagnosing" } });
    expect(openings(app)).toEqual(["prepare"]);
  });
});

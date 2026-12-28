import { InstantSchema, MS_PER_MINUTE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { stopStrays } from "../../agent/work.ts";
import { runUntilIdle } from "../../service/run.ts";
import { handClock } from "../../testing/clocks.ts";
import { FakeDisk, ROOMY_BYTES } from "../../testing/disk.ts";
import { type FakeWorld, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { POLICY_OF_SHORT_LADDER, requestsAtLadderEnd } from "../../testing/ladder-end.ts";
import { historyOf, plan, statusOf, stream, tell, twoSteps, until } from "../../testing/requests.ts";
import { endStopOfQueue, stopQueue } from "../../testing/stopped-queues.ts";
import { zodSays } from "../../testing/zod-says.ts";
import {
  LADDER_END_JSON_SCHEMA,
  LADDER_END_JSON_SCHEMA_WITHOUT_GO_ON,
  LadderEndAnswerSchema,
} from "../ladder-end-answer.ts";

const WHY_ON = "Each round was refused on another line.";
const GO_ON = { answer: "go_on", why: WHY_ON };
const REPLAN = { answer: "replan", why: "The step asks for two things at once." };
const STOP = { answer: "stop", why: "The shop keeps no price to export." };
const NO_ROOM_BYTES = 1_000;
const NOTHING_MOVED =
  "Nothing moved since the last answer of an analyst that was taken, or since the work was planned when there was none, so the work may not go on as it is planned.";
const UP_TO_THE_QUESTION = [
  "run stream-1 step 0 attempt 1",
  "gates stream-1",
  "commit stream-1 step 0",
  "run stream-1 step 1 attempt 1",
  "gates stream-1",
  "run stream-1 step 1 attempt 2",
  "gates stream-1",
];

async function planStreamRefusedOnLines(
  lines: readonly string[],
  onAnalyze?: FakeWorld["onAnalyze"],
  steps = twoSteps,
) {
  const clock = handClock();
  const disk = new FakeDisk(ROOMY_BYTES);
  const app = testApplication({ policy: POLICY_OF_SHORT_LADDER, clock, disk });
  const refused = [...lines];
  if (onAnalyze !== undefined) app.world.onAnalyze = onAnalyze;
  app.world.onGates = () => {
    const isLastStep = app.world.requests.at(-1)?.step === steps.length - 1;
    const line = isLastStep ? refused.shift() : undefined;
    return line === undefined
      ? { kind: "passed" }
      : { kind: "failed", gate: "tests", detail: `${line} is wrong` };
  };
  await plan(app, stream, steps);
  return { app, clock, disk };
}

const inTurn = (...answers: unknown[]) => {
  return () => answers.shift();
};

async function readEventsAfterQuestion(app: TestApplication) {
  const bodies = (await historyOf(app, stream)).map(({ body }) => body);
  return bodies.slice(bodies.findIndex(({ type }) => type === "AnalystAskedAtLadderEnd") + 1);
}

describe("a stream whose step used every try", () => {
  it("has an analyst read the folder of the last run and write nothing, in a session like that of one past the forecast", async () => {
    const { app } = await planStreamRefusedOnLines(["src/a.ts:1", "src/b.ts:2"]);
    await runUntilIdle(app);
    const [request, ...others] = requestsAtLadderEnd(app.world);
    const lastRun = app.world.requests.findLast(({ purpose }) => purpose === "implement");
    expect(others).toEqual([]);
    expect(request).toMatchObject({
      purpose: "analyze",
      access: "read",
      route: { runtime: "fake" },
      step: 1,
      attempt: 2,
      instructions: "Expose the books.",
      workspace: lastRun?.workspace,
      limits: lastRun?.limits,
      isolation: lastRun?.isolation,
      environment: lastRun?.environment,
      answer: LADDER_END_JSON_SCHEMA,
    });
    expect(request?.session).toBeUndefined();
    expect(app.world.opened).toHaveLength(3);
    const brief = request?.brief.opening;
    expect(brief).toContain("\n- Step 1: Add the model\n");
    expect(brief).toContain("\n- The check tests, at step 2: src/b.ts:2\n");
    expect(brief).toContain("The end of what it printed:\nsrc/b.ts:2 is wrong\n\n");
  });

  it("is stopped by the analyst of these tests, unless a test says otherwise, and parked with its sentence", async () => {
    const { app } = await planStreamRefusedOnLines(["src/a.ts:1", "src/b.ts:2"]);
    await runUntilIdle(app);
    expect(app.world.log).toEqual([...UP_TO_THE_QUESTION, "analyze stream-1"]);
    const why = "No try of the step passed.";
    expect(await readEventsAfterQuestion(app)).toMatchObject([
      { type: "AnalystSaidStopAtLadderEnd", why, usage: app.world.usage },
      { type: "StreamParked", reason: "attempts_exhausted", detail: why },
    ]);
  });

  it("has its attempts anew when the analyst says to go on, with why, and reaches the trunk", async () => {
    const { app } = await planStreamRefusedOnLines(["src/a.ts:1", "src/b.ts:2"], inTurn(GO_ON));
    await runUntilIdle(app);
    expect(app.world.log).toEqual([
      ...UP_TO_THE_QUESTION,
      "analyze stream-1",
      "run stream-1 step 1 attempt 1",
      "gates stream-1",
      "commit stream-1 step 1",
      "merge stream-1",
    ]);
    expect((await readEventsAfterQuestion(app))[0]).toEqual({
      type: "AnalystSaidGoOnAtLadderEnd",
      why: WHY_ON,
      usage: app.world.usage,
    });
  });

  it("may go on when nothing moved but the lines that its gates refused, other ones each round", async () => {
    const lines = ["src/a.ts:1", "src/b.ts:2"];
    const { app } = await planStreamRefusedOnLines(lines, inTurn(GO_ON), twoSteps.slice(0, 1));
    await runUntilIdle(app);
    const requests = requestsAtLadderEnd(app.world);
    expect(requests.map(({ answer }) => answer)).toEqual([LADDER_END_JSON_SCHEMA]);
    expect((await readEventsAfterQuestion(app))[0]?.type).toBe("AnalystSaidGoOnAtLadderEnd");
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("has the rest planned again when the analyst says so, and the reason is what its planner reads", async () => {
    const { app } = await planStreamRefusedOnLines(["src/a.ts:1", "src/b.ts:2"], inTurn(REPLAN));
    await runUntilIdle(app);
    expect((await readEventsAfterQuestion(app)).slice(0, 3)).toMatchObject([
      { type: "AnalystSaidReplan", why: REPLAN.why },
      {
        type: "ReplanningStarted",
        step: 1,
        feedback: { kind: "asked_by_analyst", why: REPLAN.why, ladderEndedOn: { kind: "gate_failed" } },
      },
      { type: "StreamReplanned", step: 1 },
    ]);
    const planner = app.world.requests.find(({ purpose }) => purpose === "replan");
    const told = planner?.brief.opening;
    expect(told).toContain(
      `\n\nWhy the analyst asked for a new plan:\n${REPLAN.why}\n\nThe plan as it was:\n`,
    );
    expect(told).toContain("this step. The end of what it printed:\nsrc/b.ts:2 is wrong\n");
    expect(told).not.toContain("forecast");
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it.each([
    ["of another question", { answer: "end", why: "It is too much." }, "answer"],
    ["with no reason", { answer: "stop" }, "why"],
    ["with a reason of spaces alone", { ...GO_ON, why: " \n" }, "why"],
  ])(
    "has its analyst asked again after an answer %s, and told what was wrong",
    async (_what, unread, field) => {
      const answers = inTurn(unread, STOP);
      const { app } = await planStreamRefusedOnLines(["src/a.ts:1", "src/b.ts:2"], answers);
      await runUntilIdle(app);
      const wrong = zodSays(LadderEndAnswerSchema, unread, field);
      const why = `The analyst ended without the answer that was asked. What was wrong: ${field} (${wrong}).`;
      expect(await readEventsAfterQuestion(app)).toMatchObject([
        { type: "AnalystFailed", why },
        { type: "AnalystSaidStopAtLadderEnd", why: STOP.why },
        { type: "StreamParked", reason: "attempts_exhausted", detail: STOP.why },
      ]);
      const [first, second] = requestsAtLadderEnd(app.world).map(({ brief }) => brief.opening);
      const told = `\n\nYou were asked before, and gave no answer that could be used: ${why}\n\nAnswer`;
      expect(second).toContain(told);
      expect(second?.replace(told, "\n\nAnswer")).toBe(first);
    },
  );

  it.each([
    [GO_ON, "AnalystSaidGoOnAtLadderEnd"],
    [REPLAN, "AnalystSaidReplan"],
    [STOP, "AnalystSaidStopAtLadderEnd"],
  ])("holds the reason of an answer cut to what the log holds: %o", async (answer, type) => {
    const long = { ...answer, why: "w".repeat(900) };
    const { app } = await planStreamRefusedOnLines(["src/a.ts:1", "src/b.ts:2"], inTurn(long));
    await runUntilIdle(app);
    const why = `${"w".repeat(494)} [cut]`;
    expect((await readEventsAfterQuestion(app))[0]).toMatchObject({ type, why });
  });

  it("is offered no go on when its gates refused the same line each round, one said all the same is refused, and it is parked with the sentence of a stop", async () => {
    const answers = inTurn(GO_ON, STOP);
    const sameLine = ["src/a.ts:1", "src/a.ts:1"];
    const { app } = await planStreamRefusedOnLines(sameLine, answers, twoSteps.slice(0, 1));
    await runUntilIdle(app);
    const requests = requestsAtLadderEnd(app.world);
    expect(requests.map(({ answer }) => answer)).toEqual([
      LADDER_END_JSON_SCHEMA_WITHOUT_GO_ON,
      LADDER_END_JSON_SCHEMA_WITHOUT_GO_ON,
    ]);
    expect(requests[0]?.brief.opening).toContain("You may not answer `go_on`, because nothing moved.");
    expect(await readEventsAfterQuestion(app)).toMatchObject([
      { type: "AnalystFailed", why: NOTHING_MOVED },
      { type: "AnalystSaidStopAtLadderEnd", why: STOP.why },
      { type: "StreamParked", reason: "attempts_exhausted", detail: STOP.why },
    ]);
  });

  it("is offered no second go on for the same refusal of the same lines, though others were refused between", async () => {
    const lines = ["src/a.ts:1", "src/b.ts:2", "src/c.ts:3", "src/b.ts:2"];
    const { app } = await planStreamRefusedOnLines(lines, inTurn(GO_ON, STOP));
    await runUntilIdle(app);
    const [first, second] = requestsAtLadderEnd(app.world);
    expect(first?.answer).toEqual(LADDER_END_JSON_SCHEMA);
    expect(second?.answer).toEqual(LADDER_END_JSON_SCHEMA_WITHOUT_GO_ON);
    expect(second?.brief.opening).toContain(
      "\n- The check tests, at step 2: src/c.ts:3\n\nYou may not answer `go_on`, because the last answer to this question was to go on, after this same refusal of the same lines.\n\n",
    );
    expect(second?.brief.opening).toContain(
      `An analyst, asked when step 2 (Add the endpoint) had used every try\nAt a cost of $0.01, it gave the step its attempts anew: ${WHY_ON}\n\n`,
    );
  });

  it("is parked for its attempts, as today, when its analyst failed as often as a step is tried", async () => {
    const crashed = { kind: "failed", why: `it crashed ${"x".repeat(600)}` };
    const answers = inTurn(crashed, crashed);
    const { app } = await planStreamRefusedOnLines(["src/a.ts:1", "src/b.ts:2"], answers);
    await runUntilIdle(app);
    const why = `it crashed ${"x".repeat(483)} [cut]`;
    expect(await readEventsAfterQuestion(app)).toMatchObject([
      { type: "AnalystFailed", why },
      { type: "AnalystFailed", why },
      { type: "StreamParked", reason: "attempts_exhausted", detail: "The gate tests failed." },
    ]);
  });

  it("waits for the runtime of its analyst until the instant that it gave, and then for room on the disk", async () => {
    const answers: unknown[] = [];
    const lines = ["src/a.ts:1", "src/b.ts:2"];
    const { app, clock, disk } = await planStreamRefusedOnLines(lines, () => answers.shift());
    const later = InstantSchema.parse(clock.now() + 30 * MS_PER_MINUTE);
    answers.push({ kind: "postponed", why: "out of quota", until: later }, STOP);
    await runUntilIdle(app);
    const hold = { runtime: "fake", until: later, why: "out of quota" };
    expect(await statusOf(app, stream)).toMatchObject({ status: "analyzing", hold });

    clock.advance(30 * MS_PER_MINUTE);
    disk.free = NO_ROOM_BYTES;
    await runUntilIdle(app);
    expect(answers).toEqual([STOP]);

    disk.free = ROOMY_BYTES;
    await runUntilIdle(app);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", detail: STOP.why });
  });
});

describe("an analyst at work at the end of the ladder", () => {
  const atWork = () => new Promise<never>(() => {});
  const lines = ["src/a.ts:1", "src/b.ts:2"];

  it("is stopped when its stream is cancelled, left alone by a boros that starts, and asked again once it is taken up", async () => {
    const { app } = await planStreamRefusedOnLines(lines, atWork);
    const working = runUntilIdle(app);
    await until(() => requestsAtLadderEnd(app.world).length === 1);
    expect(await stopStrays(app)).toBe(0);
    await tell(app, stream, { type: "CancelStream", why: "The feature was dropped." });
    await working;
    const [first] = requestsAtLadderEnd(app.world);
    expect(app.world.stopped).toEqual([{ kind: "run", ref: first?.run }]);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "cancelled" });

    app.world.onAnalyze = () => STOP;
    await tell(app, stream, { type: "ResumeStream" });
    await runUntilIdle(app);
    const second = requestsAtLadderEnd(app.world)[1];
    expect(second?.brief).toEqual(first?.brief);
    expect(second?.run).not.toEqual(first?.run);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", detail: STOP.why });
  });

  it("is asked and heard while the queue of its project is stopped, and no run follows until the stop is over", async () => {
    const { app } = await planStreamRefusedOnLines(lines, inTurn(GO_ON));
    const { onGates } = app.world;
    app.world.onGates = async (request) => {
      const outcome = await onGates(request);
      if (app.world.requests.length === 3) await stopQueue(app);
      return outcome;
    };
    await runUntilIdle(app);
    expect(app.world.log).toEqual([...UP_TO_THE_QUESTION, "analyze stream-1"]);
    expect(await statusOf(app, stream)).toMatchObject({ status: "ready", step: 1, attempt: 1 });

    app.world.onGates = onGates;
    await endStopOfQueue(app);
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });
});

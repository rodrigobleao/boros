import { runUntilIdle } from "@boros/application";
import {
  type FakeEnding,
  handClock,
  TEST_POLICY,
  TEST_PROJECT,
  type TestApplication,
  tell,
  testApplication,
} from "@boros/application/testing";
import { InstantSchema, NO_USAGE, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { overview, RequestSchema, submit } from "../../commands/commands.ts";
import { STREAM, stored, USAGE } from "../../testing/stored-events.ts";

const POLICY = PolicySchema.parse({ ...TEST_POLICY, budget: { streamUsd: 1 } });
const COST_OF_OTHER_SESSION_MICRO_USD = 250_000;
const START_MS = Date.UTC(2023, 10, 15, 8, 0);
const PUT_OFF = {
  kind: "postponed",
  until: InstantSchema.parse(Date.UTC(2023, 10, 15, 8, 30)),
  why: "Out of quota.",
} as const;
const WAITS = "waiting for fake until 2023-11-15T08:30:00.000Z: Out of quota.";

const GO_ON = { answer: "go_on", forecastUsd: 4, why: "One step is left." };
const REPLAN = { answer: "replan", why: "Both steps left change the same page." };
const END = { answer: "end", why: "The shop keeps no price to export." };

const STEPS = [
  { title: "Add the model", instructions: "Create the book model." },
  { title: "Add the endpoint", instructions: "Expose the books." },
];
const THREE_STEPS = [...STEPS, { title: "Add the page", instructions: "Show the books." }];

type RunOfTest = { readonly costMicroUsd: number; readonly ending: FakeEnding };
type WorkOfTest = {
  readonly runs?: readonly RunOfTest[];
  readonly answers?: readonly unknown[];
  readonly steps?: typeof STEPS;
};

const PAST_FORECAST: RunOfTest = {
  costMicroUsd: 1_500_000,
  ending: { kind: "succeeded", summary: "done" },
};
const WITHIN_FORECAST: RunOfTest = { ...PAST_FORECAST, costMicroUsd: 300_000 };
const PAST_FORECAST_OF_ANALYST: RunOfTest = { ...PAST_FORECAST, costMicroUsd: 3_000_000 };
const RUN_PUT_OFF: RunOfTest = { costMicroUsd: 0, ending: PUT_OFF };
const RUN_STOPPED_FROM_OUTSIDE: RunOfTest = {
  costMicroUsd: 700_000,
  ending: { kind: "answered", answer: { status: "outside", summary: "The disk is full." } },
};

function costOfNextSession({ world }: TestApplication, costMicroUsd: number): void {
  world.usage = { ...NO_USAGE, costMicroUsd };
}

function submitBooks(app: TestApplication, steps?: typeof STEPS) {
  return submit(app, TEST_PROJECT, RequestSchema.parse({ intent: "Sell books.", stream: STREAM, steps }));
}

async function booksToWorkOn({ runs = [], answers = [], steps = STEPS }: WorkOfTest) {
  const app = testApplication({ policy: POLICY, clock: handClock(START_MS) });
  const runsLeft = [...runs];
  const answersLeft = [...answers];
  app.world.onRun = () => {
    const { costMicroUsd, ending } = runsLeft.shift() ?? RUN_PUT_OFF;
    costOfNextSession(app, costMicroUsd);
    return ending;
  };
  app.world.onAnalyze = () => {
    costOfNextSession(app, COST_OF_OTHER_SESSION_MICRO_USD);
    return answersLeft.shift();
  };
  app.world.onReplan = () => {
    costOfNextSession(app, COST_OF_OTHER_SESSION_MICRO_USD);
    return PUT_OFF;
  };
  await submitBooks(app, steps);
  return app;
}

async function overviewAfterWork(work: WorkOfTest): Promise<string[]> {
  const app = await booksToWorkOn(work);
  await runUntilIdle(app);
  return overview(app);
}

describe("what a stream spent beside its forecast, on its line of the overview", () => {
  it("is there for a stream under its forecast, after what its sessions consumed", async () => {
    expect(await overviewAfterWork({ runs: [WITHIN_FORECAST] })).toEqual([
      `books  ready, step 2 of 2, attempt 1, ${WAITS}  (2 sessions, 0 tokens, $0.30, 0s)  $0.30 spent, forecast $1.00`,
    ]);
  });

  it("is there for a stream that has a plan and had no session", async () => {
    expect(await overview(await booksToWorkOn({}))).toEqual([
      "books  ready, step 1 of 2, attempt 1  $0.00 spent, forecast $1.00",
    ]);
  });

  it("is not there for a stream that has no plan yet, whatever its planning cost", async () => {
    const app = testApplication({ policy: POLICY, clock: handClock(START_MS) });
    costOfNextSession(app, COST_OF_OTHER_SESSION_MICRO_USD);
    app.world.onPlan = () => PUT_OFF;
    await submitBooks(app);
    await runUntilIdle(app);
    expect(await overview(app)).toEqual([
      `books  waiting to be planned, ${WAITS}  (1 session, 0 tokens, $0.25, 0s)`,
    ]);
  });

  it("is not there for a stream whose log holds no forecast", async () => {
    const app = testApplication({ policy: POLICY });
    const planned = { type: "StreamPlanned", intent: "Sell books.", plan: STEPS, usage: USAGE };
    await app.store.transaction((tx) => tx.append([stored(planned, 1)]));
    expect(await overview(app)).toEqual([
      "books  ready, step 1 of 2, attempt 1  (1 session, 2.0k tokens, $0.12, 1m 5s)",
    ]);
  });

  it("leaves out what a session cost that is not measured against the forecast", async () => {
    expect(await overviewAfterWork({ runs: [WITHIN_FORECAST, RUN_STOPPED_FROM_OUTSIDE] })).toEqual([
      "books  parked: blocked_outside. The disk is full.  (2 sessions, 0 tokens, $1.00, 0s)  $0.30 spent, forecast $1.00",
    ]);
  });

  it("stays there once the stream is merged", async () => {
    expect(await overviewAfterWork({ runs: [WITHIN_FORECAST, WITHIN_FORECAST] })).toEqual([
      expect.stringMatching(
        /^books {2}merged at [0-9a-f]{10} {2}\(2 sessions, 0 tokens, \$0\.60, 0s\) {2}\$0\.60 spent, forecast \$1\.00$/,
      ),
    ]);
  });
});

describe("a stream that passed its forecast, on its line of the overview", () => {
  it("is said to have passed it while its analyst reads it, and until when when its runtime put it off", async () => {
    const app = await booksToWorkOn({ runs: [PAST_FORECAST] });
    let whileAnalystReads: string[] = [];
    app.world.onAnalyze = async () => {
      whileAnalystReads = await overview(app);
      costOfNextSession(app, COST_OF_OTHER_SESSION_MICRO_USD);
      return PUT_OFF;
    };
    await runUntilIdle(app);

    expect(whileAnalystReads).toEqual([
      "books  asking the analyst, as it passed its forecast, step 2 of 2  (1 session, 0 tokens, $1.50, 0s)  $1.50 spent, forecast $1.00",
    ]);
    expect(await overview(app)).toEqual([
      `books  asking the analyst, as it passed its forecast, step 2 of 2, ${WAITS}  (2 sessions, 0 tokens, $1.75, 0s)  $1.75 spent, forecast $1.00`,
    ]);
  });
});

describe("the last answer of the analyst of a stream, on its line of the overview", () => {
  it("is that it went on and why, beside the new forecast", async () => {
    expect(await overviewAfterWork({ runs: [PAST_FORECAST], answers: [GO_ON] })).toEqual([
      `books  ready, step 2 of 2, attempt 1, ${WAITS}  (3 sessions, 0 tokens, $1.75, 0s)  $1.75 spent, forecast $4.00, its analyst went on: One step is left.`,
    ]);
  });

  it("is that it had the rest planned again and why", async () => {
    expect(await overviewAfterWork({ runs: [PAST_FORECAST], answers: [REPLAN] })).toEqual([
      `books  planning again from step 2 of 2, ${WAITS}  (3 sessions, 0 tokens, $2.00, 0s)  $2.00 spent, forecast $1.00, its analyst had the rest planned again: Both steps left change the same page.`,
    ]);
  });

  it("is that it ended the stream, with the reason once, where the line says why the stream is parked", async () => {
    expect(await overviewAfterWork({ runs: [PAST_FORECAST], answers: [END] })).toEqual([
      "books  parked: ended_by_analyst. The shop keeps no price to export.  (2 sessions, 0 tokens, $1.75, 0s)  $1.75 spent, forecast $1.00, its analyst ended the stream",
    ]);
  });

  it("has its reason when the stream it ended is parked for another one since", async () => {
    const app = await booksToWorkOn({ runs: [PAST_FORECAST], answers: [END] });
    await runUntilIdle(app);
    await tell(app, STREAM, { type: "CancelStream", why: "Dropped." });
    expect(await overview(app)).toEqual([
      "books  parked: cancelled. Dropped.  (2 sessions, 0 tokens, $1.75, 0s)  $1.75 spent, forecast $1.00, its analyst ended the stream: The shop keeps no price to export.",
    ]);
  });

  it("is the second one alone once there were two", async () => {
    const runs = [PAST_FORECAST, PAST_FORECAST_OF_ANALYST];
    expect(await overviewAfterWork({ runs, answers: [GO_ON, REPLAN], steps: THREE_STEPS })).toEqual([
      `books  planning again from step 3 of 3, ${WAITS}  (5 sessions, 0 tokens, $5.25, 0s)  $5.25 spent, forecast $4.00, its analyst had the rest planned again: Both steps left change the same page.`,
    ]);
  });

  it("is still there when the stream is merged", async () => {
    expect(await overviewAfterWork({ runs: [PAST_FORECAST, WITHIN_FORECAST], answers: [GO_ON] })).toEqual([
      expect.stringMatching(
        /^books {2}merged at [0-9a-f]{10} {2}\(3 sessions, 0 tokens, \$2\.05, 0s\) {2}\$2\.05 spent, forecast \$4\.00, its analyst went on: One step is left\.$/,
      ),
    ]);
  });

  it("has a long reason cut to the length of a detail, with a mark", async () => {
    const answers = [{ ...GO_ON, why: "w".repeat(400) }];
    expect(await overviewAfterWork({ runs: [PAST_FORECAST], answers })).toEqual([
      `books  ready, step 2 of 2, attempt 1, ${WAITS}  (3 sessions, 0 tokens, $1.75, 0s)  $1.75 spent, forecast $4.00, its analyst went on: ${"w".repeat(294)} [cut]`,
    ]);
  });

  it("has its reason on one line that commands no terminal", async () => {
    const answers = [{ ...GO_ON, why: "One step\n\u001b[31mis left.\u001b[39m\n" }];
    expect(await overviewAfterWork({ runs: [PAST_FORECAST], answers })).toEqual([
      `books  ready, step 2 of 2, attempt 1, ${WAITS}  (3 sessions, 0 tokens, $1.75, 0s)  $1.75 spent, forecast $4.00, its analyst went on: One step is left.`,
    ]);
  });
});

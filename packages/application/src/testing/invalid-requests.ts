import { PolicySchema, type StreamId } from "@boros/kernel";
import type { RunEnding, RunRequest } from "../agent/run-contract.ts";
import type { TestApplication } from "./fakes.ts";
import { mergeStreamThatGivesForecast, POLICY_WITH_ANALYST, sealStepsPastForecast } from "./past-forecast.ts";
import { TEST_POLICY } from "./projects.ts";
import { oneStep, open, plan, stream, twoSteps } from "./requests.ts";
import type { FakeWorld } from "./world.ts";

type Purpose = RunRequest["purpose"];

export const SAID_BY_VENDOR = "messages.3: text content blocks must be non-empty";
export const CALLED_INVALID = {
  kind: "invalid_request",
  why: SAID_BY_VENDOR,
} as const satisfies RunEnding;

const strongest = { runtime: "fake", model: "the-strongest" };

const ONE_ATTEMPT_OF_EACH_HAND = PolicySchema.parse({
  ...TEST_POLICY,
  maxAttemptsPerStep: 1,
  gates: { rerunsOnFailure: 0 },
  routes: { ...TEST_POLICY.routes, diagnose: strongest, rescue: strongest },
});
const READ_BY_REVIEWER = PolicySchema.parse({ ...ONE_ATTEMPT_OF_EACH_HAND, review: { fromTier: "T0" } });

function failFirstRuns(world: FakeWorld, runs: number): void {
  let left = runs;
  world.onRun = () => {
    if (left === 0) return { kind: "succeeded", summary: "done" };
    left -= 1;
    return { kind: "failed", why: "it does not build" };
  };
}

const planOneStep = (app: TestApplication) => plan(app, stream, oneStep);

export const PLANNING = {
  work: "planning",
  purpose: "plan",
  policy: ONE_ATTEMPT_OF_EACH_HAND,
  start: (app: TestApplication): Promise<unknown> => open(app, stream),
  before: [],
  after: ["implement"],
} as const;
export const RUN = {
  work: "run",
  purpose: "implement",
  policy: ONE_ATTEMPT_OF_EACH_HAND,
  start: planOneStep,
  before: [],
  after: [],
} as const;
export const REVIEW = {
  work: "review",
  purpose: "review",
  policy: READ_BY_REVIEWER,
  start: planOneStep,
  before: ["implement"],
  after: [],
} as const;
export const DIAGNOSIS = {
  work: "diagnosis",
  purpose: "diagnose",
  policy: ONE_ATTEMPT_OF_EACH_HAND,
  start: (app: TestApplication): Promise<unknown> => {
    failFirstRuns(app.world, 1);
    return planOneStep(app);
  },
  before: ["implement"],
  after: ["implement"],
} as const;
export const REPLANNING = {
  work: "replanning",
  purpose: "replan",
  policy: ONE_ATTEMPT_OF_EACH_HAND,
  start: (app: TestApplication): Promise<unknown> => {
    failFirstRuns(app.world, 2);
    return planOneStep(app);
  },
  before: ["implement", "diagnose", "implement"],
  after: ["implement"],
} as const;
export const ANALYSIS = {
  work: "analysis",
  purpose: "analyze",
  policy: POLICY_WITH_ANALYST,
  start: async (app: TestApplication): Promise<unknown> => {
    await mergeStreamThatGivesForecast(app);
    sealStepsPastForecast(app.world);
    return plan(app, stream, twoSteps);
  },
  before: ["implement"],
  after: ["implement"],
} as const;

export function callRequestsInvalid(world: FakeWorld, purpose: Purpose, times: number): void {
  let left = times;
  world.onSession = (request) => {
    if (left === 0 || request.purpose !== purpose || request.workspace.stream !== stream) return undefined;
    left -= 1;
    return CALLED_INVALID;
  };
}

export function requestsFor(world: FakeWorld, worked: StreamId = stream): RunRequest[] {
  return world.requests.filter(({ workspace }) => workspace.stream === worked);
}

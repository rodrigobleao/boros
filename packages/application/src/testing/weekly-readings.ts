import { MS_PER_DAY, MS_PER_MINUTE, NO_USAGE, type Policy } from "@boros/kernel";
import type { RunRequest } from "../agent/run-contract.ts";
import type { StoredEvent } from "../ports.ts";
import { type ProjectConfig, ProjectConfigSchema } from "../project/project.ts";
import type { WeekReading } from "../readings/week-reading.ts";
import { takeReadingsDue } from "../weekly/readings-due.ts";
import { type HandClock, handClock } from "./clocks.ts";
import { HOUR_MS } from "./daily-readings.ts";
import { TEST_POLICY, TEST_PROJECT, type TestApplication, testApplication } from "./fakes.ts";
import { historyToldBy } from "./signals.ts";
import { planned } from "./stored.ts";

export const WEEK_MS = 7 * MS_PER_DAY;
export const WEEK_UNTIL = Date.parse("2026-12-28T07:00:00.000Z");
export const WEEK_SINCE = WEEK_UNTIL - WEEK_MS;

export const COMMIT = "a".repeat(40);
export const FIRST_RUN_OF_WEEK = `propose-week-${WEEK_UNTIL}-1`;

export const costing = (costMicroUsd: number) => ({
  ...NO_USAGE,
  costMicroUsd,
  durationMs: MS_PER_MINUTE,
  turns: 1,
});

export const runStarted = (step = 0, attempt = 1) => ({
  type: "RunStarted",
  step,
  attempt,
  route: { runtime: "fake", model: "coder" },
});

export const runSucceeded = (costMicroUsd: number, step = 0, attempt = 1) => ({
  type: "RunSucceeded",
  step,
  attempt,
  usage: costing(costMicroUsd),
  summary: "It is there.",
});

export const retryAfter = (feedback: object) => ({ type: "StepRetryGranted", step: 0, attempt: 2, feedback });

export const sealed = (step = 0) => [
  { type: "GatesPassed", purpose: "step" },
  { type: "StepSealed", step, commit: COMMIT },
];

export const assessed = (files = 1) => ({
  type: "ChangeAssessed",
  head: COMMIT,
  tier: "T1",
  because: "It is small.",
  files,
  lines: files,
});

export const enteredTrunk = { type: "StreamMerged", commit: COMMIT };

export type ShapeOfStream = {
  readonly openedAt?: number;
  readonly costMicroUsd?: number;
  readonly minutes?: number;
  readonly steps?: number;
  readonly files?: number;
  readonly intent?: string;
  readonly retried?: boolean;
  readonly forecastMicroUsd?: number;
  readonly ending?: readonly unknown[];
};

export function streamOfShape(
  name: string,
  {
    openedAt = WEEK_SINCE + HOUR_MS,
    costMicroUsd = 1_000_000,
    minutes = 10,
    steps = 1,
    files = 1,
    intent = `Sell the ${name}`,
    retried = false,
    forecastMicroUsd,
    ending = [enteredTrunk],
  }: ShapeOfStream = {},
): StoredEvent[] {
  const plan = Array.from({ length: steps }, (_, step) => ({
    title: `Step ${step}`,
    instructions: "Do it.",
  }));
  const forecast =
    forecastMicroUsd === undefined
      ? {}
      : { forecast: { costMicroUsd: forecastMicroUsd, basis: "policy", streams: 0 } };
  const failure = { kind: "gate_failed", gate: "tests", detail: "It is red." };
  const endedAt = openedAt + minutes * MS_PER_MINUTE;
  const firstTry = [
    { type: "GatesFailed", purpose: "step", gate: "tests", detail: "It is red." },
    retryAfter(failure),
    runStarted(0, 2),
    runSucceeded(0, 0, 2),
  ];
  const laterSteps = plan
    .slice(1)
    .flatMap((_, index) => [runStarted(index + 1), runSucceeded(0, index + 1), ...sealed(index + 1)]);
  const later = [
    runSucceeded(costMicroUsd),
    ...(retried ? firstTry : []),
    ...sealed(),
    ...laterSteps,
    assessed(files),
    ...ending,
  ];
  return historyToldBy(name, [
    [openedAt, { ...planned(), intent, plan, ...forecast }],
    [openedAt, runStarted()],
    ...later.map((body) => [endedAt, body, "boros"] as const),
  ]);
}

export const findingOfWeek = (told: object = {}) => ({
  streams: ["books"],
  happened: "The tests refused the first try.",
  quote: "The check tests refused the work.",
  cause: "Nobody ran them.",
  certainty: "guess",
  belongsTo: "project_code",
  mended: { kind: "none" },
  proposal: { change: "They are run.", size: "small", number: "refusals, to 0" },
  mayBeWrong: "It is one stream.",
  ...told,
});

export const NOTHING_FOUND_IN_WEEK = { findings: [], unexplained: [], trends: [] };

export const isOfWeek = ({ run }: Pick<RunRequest, "run">) => run.id.startsWith("propose-week-");

export type WeekRead = {
  readonly app: TestApplication;
  readonly project: ProjectConfig;
  readonly clock: HandClock;
  readonly read: () => ReturnType<typeof takeReadingsDue>;
  readonly tell: (...histories: readonly StoredEvent[][]) => Promise<void>;
  readonly asked: () => RunRequest[];
  readonly weeks: () => Promise<WeekReading[]>;
  readonly runs: () => Promise<unknown[]>;
};

export async function weekToRead(
  histories: readonly StoredEvent[][],
  answer: object = NOTHING_FOUND_IN_WEEK,
  {
    improve = {},
    policy = TEST_POLICY,
    more = {},
  }: { improve?: object; policy?: Policy; more?: object } = {},
): Promise<WeekRead> {
  const project = ProjectConfigSchema.parse({
    ...TEST_PROJECT,
    ...more,
    improve: { weekly: {}, ...improve },
  });
  const clock = handClock(WEEK_UNTIL);
  const app = testApplication({ project, clock, policy });
  const tell = (...told: readonly StoredEvent[][]) => app.store.transaction((tx) => tx.append(told.flat()));
  await tell(...histories);
  app.world.onPropose = (request) => (isOfWeek(request) ? answer : { findings: [], unexplained: [] });
  const looks = () =>
    app.store.transaction((tx) => tx.looksOf({ organization: project.organization, project: project.id }));
  return {
    app,
    project,
    clock,
    tell,
    read: () => takeReadingsDue(app, project),
    asked: () => app.world.requests.filter(isOfWeek),
    weeks: async () => (await looks()).flatMap(({ week }) => week ?? []),
    runs: async () =>
      (await looks())
        .filter(({ run }) => run.startsWith("propose-week-"))
        .map(({ run, ending, week }) => [run, ending, week?.kind]),
  };
}

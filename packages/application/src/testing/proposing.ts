import { MS_PER_DAY, StreamIdSchema } from "@boros/kernel";
import { ProjectConfigSchema } from "../project.ts";
import { runUntilIdle } from "../run.ts";
import { handClock } from "./clocks.ts";
import { NO_REPLAN_POLICY, TEST_PROJECT, testApplication } from "./fakes.ts";
import { oneStep, plan } from "./requests.ts";

/** A project that lets boros ask work of it, a log that tells of something gone wrong, and a proposer, for the tests of proposing. */

export const id = (name: string) => StreamIdSchema.parse(name);

/** The day that these tests happen on, counted from the first instant there is, and an instant early in it. */
export const DAY = 30;
export const START_MS = DAY * MS_PER_DAY + 5_000;

export const improving = (improve: object = {}) => ProjectConfigSchema.parse({ ...TEST_PROJECT, improve });

export const PARKED =
  "parked: broken, attempts_exhausted » 1 time. The last time: The gate tests failed. It reported: 1 failed";
export const REFUSED = "gate: tests » refused work 2 times in 1 stream. The last time: 1 failed";

/** A fact that stays as it is while no step is committed, whatever boros opens for itself meanwhile. */
export const COUNTED = "numbers: steps » 0 steps committed, 0 at their first run";

/** Every fact that is read from the log of `measured`, in the order of the text. */
export const FACTS = [
  PARKED,
  REFUSED,
  "numbers: streams » 1 stream, 0 in the trunk, 0 under way",
  COUNTED,
  "numbers: readings » 0 changes read, 0 approved at the first reading",
];

export const EVIDENCE = [
  "What boros measured in the work of the project shop in the last 7 days, one fact a line:",
  ...FACTS.map((fact) => `- ${fact}`),
].join("\n");

export const proposal = (name: string, evidence: string[], intent = "Make the tests pass.") => ({
  name,
  intent,
  evidence,
});

/** What a look at a project answers when it opened these streams and nothing went wrong. */
export const opened = (...streams: string[]) => ({ opened: streams.map(id), problems: [] });
export const NOTHING = opened();

/**
 * An application whose log holds a stream that its gate parked, and whose proposer answers what is
 * given. Nothing is planned again here, so the stream is parked right after its attempts.
 */
export async function measured(improve: object = {}, proposals: unknown[] = [], policy = NO_REPLAN_POLICY) {
  const project = improving(improve);
  const clock = handClock(START_MS);
  const app = testApplication({ project, clock, policy });
  app.world.onGates = ({ workspace }) =>
    workspace.stream === "broken"
      ? { kind: "failed", gate: "tests", detail: "1 failed" }
      : { kind: "passed" };
  await plan(app, id("broken"), oneStep);
  await runUntilIdle(app);
  app.world.onPropose = () => ({ proposals });
  const asked = () => app.world.requests.filter((request) => request.purpose === "propose");
  return { app, project, clock, asked };
}

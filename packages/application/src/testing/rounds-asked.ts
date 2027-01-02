import {
  type CommitId,
  CommitIdSchema,
  type EffectId,
  type JobsToldStuck,
  PolicySchema,
  type StreamCommand,
  type StreamId,
} from "@boros/kernel";
import { type CommandResult, handleCommand } from "../log/handle-command.ts";
import type { Origin } from "../ports.ts";
import { originOfProject } from "../project/origin-of-project.ts";
import type { ProjectConfig } from "../project/project.ts";
import { type LineOfRounds, readLineOfRounds } from "../sending/line-of-rounds.ts";
import { PROJECT_CHECKED_ONCE_WHOLE } from "./checked-projects.ts";
import { type HandClock, handClock } from "./clocks.ts";
import {
  ChecksAnsweredByHand,
  first,
  second,
  third,
  type WorkWithRunsHeld,
  workUntilForgeAskedAboutEach,
} from "./entry-line.ts";
import { type TestApplication, testApplication } from "./fakes.ts";
import { TEST_POLICY } from "./projects.ts";
import { fromOwner, historyOf } from "./requests.ts";
import { sendingsRecordedIn } from "./rounds-recorded.ts";

export const SHOP: Origin = originOfProject(PROJECT_CHECKED_ONCE_WHOLE);

export const commitSent = (digit: string): CommitId => CommitIdSchema.parse(digit.repeat(40));

export type ShopWithRoundsAsked = WorkWithRunsHeld & {
  readonly app: TestApplication;
  readonly checks: ChecksAnsweredByHand;
  readonly clock: HandClock;
};

export async function askThirdFirstAndSecond(
  project: ProjectConfig = PROJECT_CHECKED_ONCE_WHOLE,
): Promise<ShopWithRoundsAsked> {
  const [checks, clock] = [new ChecksAnsweredByHand(), handClock()];
  const policy = PolicySchema.parse({ ...TEST_POLICY, maxConcurrentStreams: 3 });
  const app = testApplication({ project, checks, clock, policy });
  const asked = [third, first, second];
  const work = await workUntilForgeAskedAboutEach(app, checks, [first, second, third], asked);
  return { ...work, app, checks, clock };
}

export function readLine(app: TestApplication, origin: Origin = SHOP): Promise<LineOfRounds> {
  return app.store.transaction((tx) => readLineOfRounds(app, tx, origin));
}

export async function streamsWaiting(app: TestApplication): Promise<StreamId[]> {
  return (await readLine(app)).waiting.map(({ stream }) => stream);
}

export function giveCommand(
  app: TestApplication,
  stream: StreamId,
  command: StreamCommand,
): Promise<CommandResult> {
  return app.store.transaction((tx) => handleCommand(app, tx, fromOwner(app.ids.next()), stream, command));
}

export async function roundsAskedBy(app: TestApplication, stream: StreamId) {
  const pending = await app.store.transaction((tx) => tx.pendingEffects());
  return pending.flatMap(({ id, stream: asking, effect }) =>
    asking === stream && effect.kind === "AwaitChecks" ? [{ ...effect, id }] : [],
  );
}

export async function lastRoundAskedBy(app: TestApplication, stream: StreamId) {
  const round = (await roundsAskedBy(app, stream)).at(-1);
  if (round === undefined) throw new Error(`The stream ${stream} asked for no round.`);
  return round;
}

export async function recordRoundSent(
  app: TestApplication,
  stream: StreamId,
  commit: CommitId,
  renewedAs?: EffectId,
): Promise<EffectId> {
  const { id, ask, purpose } = await lastRoundAskedBy(app, stream);
  const round = renewedAs ?? id;
  const { kind } = await giveCommand(app, stream, { type: "RecordChecksSent", ask, purpose, commit, round });
  if (kind !== "accepted") throw new Error(`That the round ${round} was sent was ${kind}.`);
  return round;
}

async function lastRoundSentBy(app: TestApplication, stream: StreamId) {
  const { ask } = await lastRoundAskedBy(app, stream);
  const sent = sendingsRecordedIn(await historyOf(app, stream)).at(-1);
  if (sent === undefined) throw new Error(`The stream ${stream} sent no round.`);
  const { purpose, commit, round } = sent;
  return { ask, purpose, commit, round };
}

export const ONE_JOB_STUCK: JobsToldStuck = { stuckJobs: ["verify"], jobsWaiting: 1, jobsRunning: 0 };

export async function recordLastRoundToldStuck(
  app: TestApplication,
  stream: StreamId,
  seen: JobsToldStuck = ONE_JOB_STUCK,
): Promise<void> {
  const { kind } = await giveCommand(app, stream, {
    type: "RecordChecksToldStuck",
    ...(await lastRoundSentBy(app, stream)),
    ...seen,
  });
  if (kind !== "accepted") throw new Error(`That the round of ${stream} is stuck was ${kind}.`);
}

export async function recordStuckRoundWentOn(app: TestApplication, stream: StreamId): Promise<void> {
  const { ask, purpose, round } = await lastRoundSentBy(app, stream);
  const { kind } = await giveCommand(app, stream, { type: "RecordStuckChecksWentOn", ask, purpose, round });
  if (kind !== "accepted") throw new Error(`That the round of ${stream} went on was ${kind}.`);
}

import {
  type Application,
  type Asked,
  type Asker,
  askForWork,
  Closing,
  type CommandResult,
  changedNothing,
  countWithNoun,
  gateRefusalBehindPark,
  giveUpLongWaitsOnClosing,
  listRedTrunksOf,
  listStandingQueueStops,
  type PositionInEntryLine,
  type ProjectConfig,
  positionsInEntryLine,
  type Steering,
  type StoredEvent,
  standingOf,
  streamsOf,
  tellStream,
  type WorkReport,
  WorkRequestSchema,
  workUntilTold,
} from "@boros/application";
import {
  ActorIdSchema,
  HOURS_PER_DAY,
  type Hold,
  PlanSchema,
  StepPathsSchema,
  type StreamId,
  type StreamState,
  totalTokens,
} from "@boros/kernel";
import { ScriptSchema } from "@boros/runtime-scripted";
import { z } from "zod";
import { DEFAULT_SUMMARY_DAYS, MAX_STATUS_DETAIL_CHARS, OWNER, SHORT_COMMIT_CHARS } from "../constants.ts";
import { shortCommitShown } from "../history/history-words.ts";
import { acquireInstanceLock } from "../installation/instance-lock.ts";
import { describeForecastAndLastAnswer } from "../reports/overview-forecast.ts";
import { describePartsOfDivided, describePlaceAsPart } from "../reports/overview-parts.ts";
import { describeRedTrunksForStatus, describeWaitForTrunk } from "../reports/overview-red-trunk.ts";
import {
  describeReworkInOneLine,
  describeShareOfFirstPlanGroup,
  reworkLines,
} from "../reports/report-lines.ts";
import { showWhyParked } from "../reports/why-parked.ts";
import { describeStoppedQueueForStatus } from "../reports/why-queue-stopped.ts";
import { DailyReadings } from "../service/daily-readings.ts";
import { ReadingsInTurn } from "../service/readings-in-turn.ts";
import { startWakeTimer, Wakes } from "../service/wakes.ts";
import {
  costShown,
  durationShown,
  looksShown,
  shortened,
  tokensShown,
  usageShown,
} from "../shared/format.ts";
import { Readings } from "../shared/readings.ts";

/**
 * A step as it is written in a request: what an agent is asked to do, in words. A step may bring a
 * script instead, which the scripted runtime follows without a model. The script travels as the
 * instructions of its step.
 */
const StepSchema = z.union([
  z.object({ title: z.string(), instructions: z.string(), paths: StepPathsSchema.optional() }).strict(),
  z
    .object({ title: z.string(), script: ScriptSchema, paths: StepPathsSchema.optional() })
    .strict()
    .transform(({ script, ...step }) => ({ ...step, instructions: JSON.stringify(script) })),
]);

/**
 * A request as it is written in a file: the request that every entry point takes, where a step may
 * bring a script. A request without steps is planned by boros.
 */
export const RequestSchema = z.object({
  ...WorkRequestSchema.shape,
  steps: z.array(StepSchema).readonly().pipe(PlanSchema).optional(),
});
export type Request = z.infer<typeof RequestSchema>;

/** Who a command of this command line comes from, in a project: its owner. */
function owner(project: ProjectConfig): Asker {
  return { project, actor: { kind: "person", id: ActorIdSchema.parse(OWNER) } };
}

export function submit(app: Application, project: ProjectConfig, request: Request): Promise<Asked> {
  return askForWork(app, owner(project), request);
}

/**
 * Tells a stream what its owner says from the command line: stop, go on, or enter the trunk. A
 * stream that is stopped has its work ended at once, also when another boros is the one working.
 */
export function tell(
  app: Application,
  project: ProjectConfig,
  stream: StreamId,
  command: Steering,
): Promise<CommandResult> {
  return tellStream(app, owner(project), stream, command);
}

/**
 * Works until nothing is left to do, as the only process in the data folder. With `wait`, a stream
 * whose runtime refused work is not left behind: boros sleeps until the runtime takes work again.
 */
export async function work(app: Application, dataDir: string, wait = false): Promise<void> {
  await workUntilToldToStop(app, dataDir, wait, new Promise(() => {}));
}

export async function workUntilToldToStop(
  composed: Application,
  dataDir: string,
  wait: boolean,
  toldToStop: Promise<unknown>,
): Promise<void> {
  const lock = await acquireInstanceLock(dataDir);
  const closing = new Closing();
  const wakes = new Wakes();
  const app = giveUpLongWaitsOnClosing(composed, closing);
  void toldToStop.then(() => {
    closing.beginClosing();
    wakes.close();
  });
  try {
    await workUntilTold(app, {
      before: async () => {
        await new Readings(app).read();
        await new DailyReadings(app, new ReadingsInTurn(app)).takeDueReadings();
      },
      // The sleep answers that there is work again. With nothing to sleep for, the work is over.
      wait: (ms) => wait && ms !== undefined && wakes.wait(ms),
      startWakeTimer,
    });
  } finally {
    lock.release();
  }
}

function waiting(hold: Hold | undefined): string {
  if (!hold) return "";
  return `, waiting for ${hold.runtime} until ${new Date(hold.until).toISOString()}: ${hold.why}`;
}

/** What a merged stream whose change changes no file did: nothing, because the request already held. */
const HELD_ALREADY = "the request already held, nothing was changed";

const WHY_ANALYST_IS_ASKED = {
  past_forecast: "as it passed its forecast",
  ladder_end: "as its step used every try",
} as const;

function describeState(state: StreamState, history: readonly StoredEvent[]): string {
  switch (state.status) {
    case "merged":
      return `merged at ${state.commit.slice(0, SHORT_COMMIT_CHARS)}${changedNothing(history) ? `: ${HELD_ALREADY}` : ""}`;
    case "parked": {
      const why = showWhyParked(state.detail, gateRefusalBehindPark(history)?.detail);
      return `parked: ${state.reason}. ${shortened(why, MAX_STATUS_DETAIL_CHARS)}`;
    }
    case "divided":
      return describePartsOfDivided(state.parts);
    case "ready":
      return `ready, step ${state.step + 1} of ${state.plan.length}, attempt ${state.attempt}${waiting(state.hold)}`;
    case "running":
    case "verifying":
    case "sealing":
      return `${state.status}, step ${state.step + 1} of ${state.plan.length}, attempt ${state.attempt}`;
    case "diagnosing":
      return `diagnosing why step ${state.step + 1} of ${state.plan.length} keeps failing${waiting(state.hold)}`;
    case "replanning":
      return `planning again from step ${state.step + 1} of ${state.plan.length}${waiting(state.hold)}`;
    case "analyzing":
      return `asking the analyst, ${WHY_ANALYST_IS_ASKED[state.question]}, step ${state.step + 1} of ${state.plan.length}${waiting(state.hold)}`;
    case "queued":
      return `waiting to be planned${waiting(state.hold)}`;
    case "planning":
      return "planning";
    case "checking":
      return "waiting for the checks at the remote of its whole change";
    case "assessing":
      return "assessing what it changed";
    case "proving":
      return "waiting for its last gates before the trunk";
    case "reviewing":
      return `reviewing, round ${state.reviewRound}, tier ${state.tier}${waiting(state.hold)}`;
    default:
      return state.status;
  }
}

function describePositionInEntryLine(found: PositionInEntryLine | undefined): string {
  return found === undefined ? "" : `, ${found.position} of ${found.streamsInLine} in the line to the trunk`;
}

export async function overview(app: Application): Promise<string[]> {
  const lines: string[] = [];
  for (const project of app.projects.all()) {
    const streams = await streamsOf(app, project);
    const positions = await positionsInEntryLine(app, streams);
    const redTrunks = await listRedTrunksOf(app, project);
    for (const { id, state, history, sessions, usage } of streams) {
      const consumed = sessions === 0 ? "" : `  (${usageShown(sessions, usage)})`;
      const where = describeWaitForTrunk(id, state, redTrunks) ?? describeState(state, history);
      const inLine = describePositionInEntryLine(positions.get(id));
      const forecast = describeForecastAndLastAnswer(state, history);
      const besideForecast = forecast === "" ? "" : `  ${forecast}`;
      const place = describePlaceAsPart(state.part);
      lines.push(`${id}  ${where}${inLine}${place}${consumed}${besideForecast}`);
    }
  }
  return lines;
}

export async function status(app: Application, project: ProjectConfig): Promise<string[]> {
  const { underWay, merged } = await standingOf(app, project, DEFAULT_SUMMARY_DAYS);
  return [
    `${underWay} under way, ${merged} merged in the last ${DEFAULT_SUMMARY_DAYS * HOURS_PER_DAY} hours`,
    ...(await listStandingQueueStops(app)).map(describeStoppedQueueForStatus),
    ...(await describeRedTrunksForStatus(app)),
    ...(await overview(app)),
  ];
}

const shown = (value: number | undefined, show: (value: number) => string) =>
  value === undefined ? "none yet" : show(value);

/** The rungs of the ladder that a failing step climbs: how many steps reached each, and how many it finished. */
function ladderLines({ attempts, diagnosis, rescue, contenders, replan }: WorkReport["ladder"]): string[] {
  return [
    `attempts  ${countWithNoun(attempts.reached, "step")} tried, ${attempts.solved} finished by the hands that started them`,
    `diagnoses ${diagnosis.asked} asked, ${diagnosis.answered} answered, ${countWithNoun(diagnosis.finished, "step")} finished after one, ${diagnosis.replanned} went on to a new plan`,
    `rescues   ${countWithNoun(rescue.reached, "step")} handed to the rescue, ${rescue.solved} finished by it`,
    ...contenders.map(
      (each, place) =>
        `contender ${place + 1}  ${countWithNoun(each.reached, "step")} handed over, ${each.solved} finished there`,
    ),
    `replans   ${countWithNoun(replan.reached, "new plan")} of what was left, ${replan.solved} carried out to the last step`,
  ];
}

const CONDITION_NOT_RECORDED = "not recorded";

type SplitEntry = Pick<
  WorkReport,
  "streams" | "merged" | "reviewed" | "approvedAtFirstReading" | "costMicroUsdPerMerged" | "rework"
>;

function describeSplitEntry(entry: SplitEntry): string {
  const approval = `${entry.approvedAtFirstReading} of ${countWithNoun(entry.reviewed, "change")} approved at the first reading`;
  const cost = `median cost per merged stream ${shown(entry.costMicroUsdPerMerged, costShown)}`;
  return `${countWithNoun(entry.streams, "stream")}, ${entry.merged} merged, ${approval}, ${cost}, ${describeReworkInOneLine(entry)}`;
}

function splitLines({ byPolicyHash, byBorosCommit, byFirstPlanSize }: WorkReport): string[] {
  return [
    ...byPolicyHash.map(
      (entry) => `policy    ${entry.policyHash ?? CONDITION_NOT_RECORDED}: ${describeSplitEntry(entry)}`,
    ),
    ...byBorosCommit.map((entry) => {
      const { borosCommit } = entry;
      const commit = borosCommit === undefined ? CONDITION_NOT_RECORDED : shortCommitShown(borosCommit);
      return `boros     ${commit}: ${describeSplitEntry(entry)}`;
    }),
    ...byFirstPlanSize.map(
      (entry) =>
        `size      ${describeShareOfFirstPlanGroup(entry, byFirstPlanSize)}: ${describeSplitEntry(entry)}`,
    ),
  ];
}

/** A report as a person reads it. What was spent is the total of the period, with the looks. */
export function reportLines(found: WorkReport): string[] {
  const parked = Object.entries(found.parked).map(([reason, count]) => `${count} ${reason}`);
  const stopped = parked.length === 0 ? "0 parked" : `parked: ${parked.join(", ")}`;
  const held =
    found.mergedChangedNothing === 0
      ? ""
      : ` (${found.mergedChangedNothing} of them changed nothing: the request already held)`;
  const divided = found.divided === 0 ? "" : `, ${found.divided} divided`;
  const median = [
    shown(found.sessionsPerMerged, (value) => countWithNoun(value, "session")),
    shown(found.tokensPerMerged, (value) => `${tokensShown(value)} tokens`),
    shown(found.costMicroUsdPerMerged, costShown),
    shown(found.msToMerge, (value) => `${durationShown(value)} to the trunk`),
  ];
  const { owner } = found;
  const steps = owner.resumed + owner.authorized + owner.cancelled;
  const stepsIn = `${countWithNoun(steps, "time")} in ${countWithNoun(owner.streams, "stream")}`;
  const which = `${owner.resumed} resumed, ${owner.authorized} let in afterwards, ${owner.cancelled} cancelled or stopped`;
  const without = `${countWithNoun(found.mergedWithoutOwner, "stream")} reached the trunk without it`;
  return [
    `streams   ${found.streams}: ${found.merged} merged${held}, ${found.open} under way${divided}, ${stopped}`,
    `median    ${found.merged === 0 ? "no stream reached the trunk yet" : median.join(", ")}`,
    `reviews   ${countWithNoun(found.reviewed, "change")} read, ${found.approvedAtFirstReading} approved at the first reading`,
    `steps     ${found.steps} committed, ${found.stepsAtFirstRun} at their first run`,
    ...ladderLines(found.ladder),
    `plans     ${countWithNoun(found.planned, "stream")} planned by boros, ${countWithNoun(found.planningsFailed, "planning")} that gave no plan`,
    `gates     ${countWithNoun(found.gatesAskedAgain, "refusal")} asked again, ${found.gateRefusalsNotRepeated} of them did not repeat`,
    `routes    ${countWithNoun(found.sessionsOnOtherRoute, "session")} on another route while their own was held`,
    `owner     stepped in ${stepsIn}: ${which}; ${without}`,
    ...reworkLines(found),
    ...splitLines(found),
    `looks     ${looksShown(found.looks)}`,
    `spent     ${tokensShown(totalTokens(found.usage))} tokens, ${costShown(found.usage.costMicroUsd)}`,
  ];
}

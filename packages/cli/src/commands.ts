import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import {
  type Application,
  type CommandResult,
  capsReached,
  handleCommand,
  nextWake,
  type ProjectConfig,
  type ReachedCap,
  reportOf,
  runUntilIdle,
  type Steering,
  sessionsOf,
  stateOf,
  steer,
  stopStrays,
  usageOf,
  type WorkReport,
} from "@boros/application";
import {
  ActorSchema,
  CommandIdSchema,
  type Hold,
  InstantSchema,
  IntentSchema,
  PlanSchema,
  type StreamCommand,
  type StreamId,
  StreamIdSchema,
  type StreamState,
  totalTokens,
} from "@boros/kernel";
import { ScriptSchema } from "@boros/runtime-scripted";
import { z } from "zod";
import { OWNER, SHORT_COMMIT_CHARS } from "./constants.ts";
import { costShown, durationShown, tokensShown, usageShown } from "./format.ts";
import { acquireInstanceLock } from "./instance-lock.ts";

const MS_PER_DAY = 86_400_000;

/**
 * A step as it is written in a request: what an agent is asked to do, in words. A step may bring a
 * script instead, which the scripted runtime follows without a model.
 */
const StepSchema = z.union([
  z.object({ title: z.string(), instructions: z.string() }).strict(),
  z.object({ title: z.string(), script: ScriptSchema }).strict(),
]);

/**
 * A request as it is written in a file: what is wanted and, for whoever already knows them, the
 * steps to carry it out. A request without steps is planned by boros.
 */
export const RequestSchema = z.object({
  stream: StreamIdSchema.optional(),
  intent: IntentSchema,
  steps: z.array(StepSchema).min(1).optional(),
});
export type Request = z.infer<typeof RequestSchema>;

export type Submission = {
  readonly stream: StreamId;
  readonly result: CommandResult;
};

/** What a request asks of a stream: to carry out the steps it brings, or to plan them first. */
function commandOf(request: Request): StreamCommand {
  const { intent, steps } = request;
  if (!steps) return { type: "OpenStream", intent };
  const plan = PlanSchema.parse(
    steps.map((step) => ({
      title: step.title,
      instructions: "script" in step ? JSON.stringify(step.script) : step.instructions,
    })),
  );
  return { type: "PlanStream", intent, plan };
}

export async function submit(
  app: Application,
  project: ProjectConfig,
  request: Request,
): Promise<Submission> {
  const stream = request.stream ?? StreamIdSchema.parse(randomUUID());
  const meta = {
    id: CommandIdSchema.parse(app.ids.next()),
    organization: project.organization,
    project: project.id,
    actor: ActorSchema.parse({ kind: "person", id: OWNER }),
    issuedAt: app.clock.now(),
  };
  const result = await app.store.transaction((tx) =>
    handleCommand(app, tx, meta, stream, commandOf(request)),
  );
  return { stream, result };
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
  const meta = {
    id: CommandIdSchema.parse(app.ids.next()),
    organization: project.organization,
    project: project.id,
    actor: ActorSchema.parse({ kind: "person", id: OWNER }),
    issuedAt: app.clock.now(),
  };
  return steer(app, meta, stream, command);
}

/**
 * Works until nothing is left to do, as the only process in the data folder. With `wait`, a stream
 * whose runtime refused work is not left behind: boros sleeps until the runtime takes work again.
 */
export async function work(app: Application, dataDir: string, wait = false): Promise<void> {
  const lock = await acquireInstanceLock(dataDir);
  try {
    // What a boros that died left under way for a stream that no longer waits for it is ended first.
    await stopStrays(app);
    for (;;) {
      await runUntilIdle(app);
      const wake = wait ? await nextWake(app) : undefined;
      if (wake === undefined) return;
      await sleep(Math.max(0, wake - app.clock.now()));
    }
  } finally {
    lock.release();
  }
}

function waiting(hold: Hold | undefined): string {
  if (!hold) return "";
  return `, waiting for ${hold.runtime} until ${new Date(hold.until).toISOString()}: ${hold.why}`;
}

function describeState(state: StreamState): string {
  switch (state.status) {
    case "merged":
      return `merged at ${state.commit.slice(0, SHORT_COMMIT_CHARS)}`;
    case "parked":
      return `parked: ${state.reason}. ${state.detail}`;
    case "ready":
      return `ready, step ${state.step + 1} of ${state.plan.length}, attempt ${state.attempt}${waiting(state.hold)}`;
    case "running":
    case "verifying":
    case "sealing":
      return `${state.status}, step ${state.step + 1} of ${state.plan.length}, attempt ${state.attempt}`;
    case "queued":
      return `waiting to be planned${waiting(state.hold)}`;
    case "planning":
      return "planning";
    case "assessing":
      return "assessing what it changed";
    case "reviewing":
      return `reviewing, round ${state.reviewRound}, tier ${state.tier}${waiting(state.hold)}`;
    default:
      return state.status;
  }
}

/** One line per stream, in the order they were created: where it is, and what its sessions consumed. */
export function overview(app: Application): Promise<string[]> {
  return app.store.transaction(async (tx) => {
    const lines: string[] = [];
    const histories = [];
    for (const stream of await tx.streams()) {
      const history = await tx.eventsOf(stream);
      histories.push(history);
      const sessions = sessionsOf(history);
      const consumed = sessions === 0 ? "" : `  (${usageShown(sessions, usageOf(history))})`;
      lines.push(`${stream}  ${describeState(stateOf(history))}${consumed}`);
    }
    return [...lines, ...capsReached(app, histories).map(capLine)];
  });
}

/** Why the streams of a project start nothing: the project spent what it may in seven days. */
function capLine(cap: ReachedCap): string {
  const until = new Date(cap.until).toISOString();
  const money = `${costShown(cap.spentMicroUsd)} of the ${costShown(cap.capMicroUsd)}`;
  return `project ${cap.project}  starts nothing until ${until}: it spent ${money} it may spend in seven days`;
}

/** The report of the work of a project, over the last days when a number of them is given. */
export async function report(app: Application, project: ProjectConfig, days?: number): Promise<WorkReport> {
  const since =
    days === undefined ? undefined : InstantSchema.parse(Math.max(0, app.clock.now() - days * MS_PER_DAY));
  const histories = await app.store.transaction(async (tx) => {
    const all = [];
    const origin = { organization: project.organization, project: project.id };
    for (const stream of await tx.streamsOf(origin)) all.push(await tx.eventsOf(stream));
    return all;
  });
  return reportOf(histories, since);
}

const shown = (value: number | undefined, show: (value: number) => string) =>
  value === undefined ? "none yet" : show(value);

/** A report as a person reads it. */
export function reportLines(found: WorkReport): string[] {
  const parked = Object.entries(found.parked).map(([reason, count]) => `${count} ${reason}`);
  const stopped = parked.length === 0 ? "0 parked" : `parked: ${parked.join(", ")}`;
  const median = [
    shown(found.sessionsPerMerged, (value) => `${value} sessions`),
    shown(found.tokensPerMerged, (value) => `${tokensShown(value)} tokens`),
    shown(found.costMicroUsdPerMerged, costShown),
    shown(found.msToMerge, (value) => `${durationShown(value)} to the trunk`),
  ];
  return [
    `streams   ${found.streams}: ${found.merged} merged, ${found.open} under way, ${stopped}`,
    `median    ${found.merged === 0 ? "no stream reached the trunk yet" : median.join(", ")}`,
    `reviews   ${found.reviewed} changes read, ${found.approvedAtFirstReading} approved at the first reading`,
    `steps     ${found.steps} committed, ${found.stepsAtFirstRun} at their first run`,
    `rescues   ${found.rescued} streams handed to the rescue, ${found.rescuedAndMerged} of them merged`,
    `plans     ${found.planned} streams planned by boros, ${found.planningsFailed} plannings that gave no plan`,
    `gates     ${found.gatesAskedAgain} refusals asked again, ${found.gateRefusalsNotRepeated} of them did not repeat`,
    `spent     ${tokensShown(totalTokens(found.usage))} tokens, ${costShown(found.usage.costMicroUsd)}`,
  ];
}

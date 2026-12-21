import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import {
  type Application,
  type CommandResult,
  handleCommand,
  nextWake,
  type ProjectConfig,
  runsOf,
  runUntilIdle,
  stateOf,
  usageOf,
} from "@boros/application";
import {
  ActorSchema,
  CommandIdSchema,
  type Hold,
  IntentSchema,
  PlanSchema,
  type StreamId,
  StreamIdSchema,
  type StreamState,
} from "@boros/kernel";
import { ScriptSchema } from "@boros/runtime-scripted";
import { z } from "zod";
import { OWNER, SHORT_COMMIT_CHARS } from "./constants.ts";
import { usageShown } from "./format.ts";
import { acquireInstanceLock } from "./instance-lock.ts";

/**
 * A step as it is written in a request: what an agent is asked to do, in words. A step may bring a
 * script instead, which the scripted runtime follows without a model.
 */
const StepSchema = z.union([
  z.object({ title: z.string(), instructions: z.string() }).strict(),
  z.object({ title: z.string(), script: ScriptSchema }).strict(),
]);

/**
 * A request as it is written in a file: what is wanted, and the steps to carry it out.
 * While boros has no planner, whoever asks also says the steps.
 */
export const RequestSchema = z.object({
  stream: StreamIdSchema.optional(),
  intent: IntentSchema,
  steps: z.array(StepSchema).min(1),
});
export type Request = z.infer<typeof RequestSchema>;

export type Submission = {
  readonly stream: StreamId;
  readonly result: CommandResult;
};

export function submit(app: Application, project: ProjectConfig, request: Request): Submission {
  const stream = request.stream ?? StreamIdSchema.parse(randomUUID());
  const plan = PlanSchema.parse(
    request.steps.map((step) => ({
      title: step.title,
      instructions: "script" in step ? JSON.stringify(step.script) : step.instructions,
    })),
  );
  const meta = {
    id: CommandIdSchema.parse(app.ids.next()),
    organization: project.organization,
    project: project.id,
    actor: ActorSchema.parse({ kind: "person", id: OWNER }),
    issuedAt: app.clock.now(),
  };
  const result = app.store.transaction((tx) =>
    handleCommand(app, tx, meta, stream, { type: "PlanStream", intent: request.intent, plan }),
  );
  return { stream, result };
}

/**
 * Works until nothing is left to do, as the only process in the data folder. With `wait`, a stream
 * whose runtime refused work is not left behind: boros sleeps until the runtime takes work again.
 */
export async function work(app: Application, dataDir: string, wait = false): Promise<void> {
  const lock = await acquireInstanceLock(dataDir);
  try {
    for (;;) {
      await runUntilIdle(app);
      const wake = wait ? nextWake(app) : undefined;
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
    case "assessing":
      return "assessing what it changed";
    case "reviewing":
      return `reviewing, round ${state.reviewRound}, tier ${state.tier}${waiting(state.hold)}`;
    default:
      return state.status;
  }
}

/** One line per stream, in the order they were created: where it is, and what its runs consumed. */
export function overview(app: Application): string[] {
  return app.store.transaction((tx) =>
    tx.streams().map((stream) => {
      const history = tx.eventsOf(stream);
      const runs = runsOf(history);
      const consumed = runs === 0 ? "" : `  (${usageShown(runs, usageOf(history))})`;
      return `${stream}  ${describeState(stateOf(history))}${consumed}`;
    }),
  );
}

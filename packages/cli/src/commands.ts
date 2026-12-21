import { randomUUID } from "node:crypto";
import {
  type Application,
  type CommandResult,
  handleCommand,
  type ProjectConfig,
  runUntilIdle,
  stateOf,
} from "@boros/application";
import {
  ActorSchema,
  CommandIdSchema,
  IntentSchema,
  PlanSchema,
  type StreamId,
  StreamIdSchema,
  type StreamState,
} from "@boros/kernel";
import { ScriptSchema } from "@boros/runtime-scripted";
import { z } from "zod";
import { OWNER, SHORT_COMMIT_CHARS } from "./constants.ts";
import { acquireInstanceLock } from "./instance-lock.ts";

/**
 * A request as it is written in a file: what is wanted, and the steps to carry it out.
 * While boros has no planner, each step brings the script that the scripted runtime follows.
 */
export const RequestSchema = z.object({
  stream: StreamIdSchema.optional(),
  intent: IntentSchema,
  steps: z.array(z.object({ title: z.string(), script: ScriptSchema })).min(1),
});
export type Request = z.infer<typeof RequestSchema>;

export type Submission = {
  readonly stream: StreamId;
  readonly result: CommandResult;
};

export function submit(app: Application, project: ProjectConfig, request: Request): Submission {
  const stream = request.stream ?? StreamIdSchema.parse(randomUUID());
  const plan = PlanSchema.parse(
    request.steps.map(({ title, script }) => ({ title, instructions: JSON.stringify(script) })),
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

/** Works until nothing is left to do, as the only process in the data folder. */
export async function work(app: Application, dataDir: string): Promise<void> {
  const lock = acquireInstanceLock(dataDir);
  try {
    await runUntilIdle(app);
  } finally {
    lock.release();
  }
}

function describeState(state: StreamState): string {
  switch (state.status) {
    case "merged":
      return `merged at ${state.commit.slice(0, SHORT_COMMIT_CHARS)}`;
    case "parked":
      return `parked: ${state.reason}. ${state.detail}`;
    case "ready":
    case "running":
    case "verifying":
    case "sealing":
      return `${state.status}, step ${state.step + 1} of ${state.plan.length}, attempt ${state.attempt}`;
    default:
      return state.status;
  }
}

/** One line per stream, in the order they were created. */
export function overview(app: Application): string[] {
  return app.store.transaction((tx) =>
    tx.streams().map((stream) => `${stream}  ${describeState(stateOf(tx.eventsOf(stream)))}`),
  );
}

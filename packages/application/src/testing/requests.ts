import {
  ActorSchema,
  CommandIdSchema,
  type CommandMeta,
  InstantSchema,
  type Plan,
  PlanSchema,
  type StreamId,
  StreamIdSchema,
  type StreamState,
} from "@boros/kernel";
import { type CommandResult, handleCommand } from "../handle-command.ts";
import { stateOf } from "../history.ts";
import type { StoredEvent } from "../ports.ts";
import { TEST_PROJECT, type TestApplication } from "./fakes.ts";

/** A stream, a plan and a person to ask for them, shared by the tests of the application. */

export const stream: StreamId = StreamIdSchema.parse("stream-1");

export const twoSteps: Plan = PlanSchema.parse([
  { title: "Add the model", instructions: "Create the book model." },
  { title: "Add the endpoint", instructions: "Expose the books." },
]);

export const oneStep: Plan = PlanSchema.parse([twoSteps[0]]);

export function fromOwner(commandId: string, project = TEST_PROJECT.id): CommandMeta {
  return {
    id: CommandIdSchema.parse(commandId),
    organization: TEST_PROJECT.organization,
    project,
    actor: ActorSchema.parse({ kind: "person", id: "ana" }),
    issuedAt: InstantSchema.parse(1),
  };
}

export function plan(
  app: TestApplication,
  id: StreamId,
  steps: Plan,
  commandId = `plan-${id}`,
): Promise<CommandResult> {
  return app.store.transaction((tx) =>
    handleCommand(app, tx, fromOwner(commandId), id, {
      type: "PlanStream",
      intent: "Sell books",
      plan: steps,
    }),
  );
}

/** Opens a stream with an intent alone, for boros to plan. */
export function open(app: TestApplication, id: StreamId, intent = "Sell books"): Promise<CommandResult> {
  return app.store.transaction((tx) =>
    handleCommand(app, tx, fromOwner(`open-${id}`), id, { type: "OpenStream", intent }),
  );
}

export function historyOf(app: TestApplication, id: StreamId): Promise<StoredEvent[]> {
  return app.store.transaction((tx) => tx.eventsOf(id));
}

export async function statusOf(app: TestApplication, id: StreamId): Promise<StreamState> {
  return stateOf(await historyOf(app, id));
}

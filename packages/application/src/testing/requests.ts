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
import { type CommandResult, handleCommand } from "../log/handle-command.ts";
import { stateOf } from "../log/history.ts";
import type { StoredEvent } from "../ports.ts";
import { type Steering, steer } from "../service/steer.ts";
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
  intent = "Sell books",
): Promise<CommandResult> {
  return app.store.transaction((tx) =>
    handleCommand(app, tx, fromOwner(commandId), id, {
      type: "PlanStream",
      intent,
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

export function historyOf(app: TestApplication, id: StreamId): Promise<readonly StoredEvent[]> {
  return app.store.transaction((tx) => tx.eventsOf(id));
}

export async function statusOf(app: TestApplication, id: StreamId): Promise<StreamState> {
  return stateOf(await historyOf(app, id));
}

/** Tells a stream what whoever answers for it says: stop, go on, or enter the trunk. */
export function tell(app: TestApplication, id: StreamId, command: Steering): Promise<CommandResult> {
  return steer(app, fromOwner(app.ids.next()), id, command);
}

/**
 * Lets everything go on that needs nothing from outside, until something holds. The world of these
 * tests answers without waiting, so what has not happened after this many turns never will. The
 * wait then fails and says what it waited for, as the test wrote it: a wait that ended quietly
 * would let the test go on as if it had happened.
 */
export async function until(holds: () => boolean | Promise<boolean>): Promise<void> {
  for (let turn = 0; turn < 10_000; turn++) {
    if (await holds()) return;
    await Promise.resolve();
  }
  throw new Error(`What the test waited for did not happen in 10000 turns: ${holds.toString()}`);
}

const TURNS_FOR_WORK_WITHOUT_A_PLACE_TO_REACH_ITS_REVIEW = 2_000;

export async function letWorkSettle(): Promise<void> {
  for (let turn = 0; turn < TURNS_FOR_WORK_WITHOUT_A_PLACE_TO_REACH_ITS_REVIEW; turn++)
    await Promise.resolve();
}

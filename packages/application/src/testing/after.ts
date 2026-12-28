import { type StreamCommand, type StreamId, StreamIdSchema } from "@boros/kernel";
import { type CommandResult, handleCommand } from "../log/handle-command.ts";
import type { RecordedCommand, StoredEvent } from "../ports.ts";
import { type TestApplication, testApplication } from "./fakes.ts";
import { MemoryStore } from "./memory-store.ts";
import { fromOwner, historyOf, twoSteps } from "./requests.ts";

export const named = StreamIdSchema.parse("named-first");
export const waiting = StreamIdSchema.parse("waits-for-it");

export function applicationThatKeepsCommands() {
  const store = new MemoryStore();
  const commands: RecordedCommand[] = [];
  const app = testApplication({
    store: {
      close: () => {},
      transaction: (work) =>
        store.transaction((tx) =>
          work({
            ...tx,
            recordCommand: (command) => {
              commands.push(command);
              return tx.recordCommand(command);
            },
          }),
        ),
    },
  });
  return { app, store, commands };
}

export async function askStreamAfter(
  app: TestApplication,
  id: StreamId,
  after: StreamId[],
  asked: "with its steps" | "with none" = "with its steps",
): Promise<void> {
  const command: StreamCommand =
    asked === "with none"
      ? { type: "OpenStream", intent: "Sell maps", after }
      : { type: "PlanStream", intent: "Sell maps", plan: twoSteps, after };
  await app.store.transaction((tx) => handleCommand(app, tx, fromOwner(`ask-${id}`), id, command));
}

export function replaceNameInAfterOf(
  app: TestApplication,
  id: StreamId,
  replaced: StreamId,
  replacement: StreamId,
): Promise<CommandResult> {
  const command: StreamCommand = { type: "ReplaceAfter", replaced, replacement };
  return app.store.transaction((tx) => handleCommand(app, tx, fromOwner(app.ids.next()), id, command));
}

export async function eventTypesOf(app: TestApplication, id: StreamId): Promise<string[]> {
  return (await historyOf(app, id)).map(({ body }) => body.type);
}

export async function parksOf(app: TestApplication, id: StreamId): Promise<StoredEvent["body"][]> {
  return (await historyOf(app, id)).map(({ body }) => body).filter(({ type }) => type === "StreamParked");
}

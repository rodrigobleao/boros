import type { StreamId } from "@boros/kernel";
import { type CommandResult, handleCommand } from "../log/handle-command.ts";
import type { TestApplication } from "./fakes.ts";
import { fromOwner } from "./requests.ts";

export function sayUrgency(app: TestApplication, id: StreamId, urgent: boolean): Promise<CommandResult> {
  const command = { type: "SayUrgency", urgent } as const;
  return app.store.transaction((tx) => handleCommand(app, tx, fromOwner(app.ids.next()), id, command));
}

import type { StreamId } from "@boros/kernel";
import { type CommandResult, handleCommand } from "../log/handle-command.ts";
import type { TestApplication } from "./fakes.ts";
import { fromOwner } from "./requests.ts";

/** Opens a stream as boros does for itself: the system is behind its first event, at the time of the clock. */
export function openOwn(
  app: TestApplication,
  stream: StreamId,
  evidence: string[],
  intent = "Sell books",
): Promise<CommandResult> {
  const meta = {
    ...fromOwner(`own-${stream}`),
    actor: { kind: "system" } as const,
    issuedAt: app.clock.now(),
  };
  return app.store.transaction((tx) =>
    handleCommand(app, tx, meta, stream, { type: "OpenStream", intent, evidence }),
  );
}

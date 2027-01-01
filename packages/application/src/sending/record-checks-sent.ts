import type { CommitId, Effect, EffectId } from "@boros/kernel";
import { handleCommand, systemCommandMeta } from "../log/handle-command.ts";
import type { Application, PendingEffect, StoredEvent, WorkTransaction } from "../ports.ts";

export type AwaitedChecks = Pick<Extract<Effect, { kind: "AwaitChecks" }>, "purpose" | "ask" | "roundOwed">;

export type SendingOfRound = AwaitedChecks & { readonly round: EffectId; readonly commit: CommitId };

function isSendingRecorded(
  history: readonly StoredEvent[],
  { round, commit }: Pick<SendingOfRound, "round" | "commit">,
): boolean {
  return history.some(
    ({ body }) => body.type === "ChecksSent" && body.round === round && body.commit === commit,
  );
}

export async function recordChecksSentIn(
  app: Application,
  tx: WorkTransaction,
  { stream, origin }: Pick<PendingEffect, "stream" | "origin">,
  { round, purpose, ask, commit }: SendingOfRound,
): Promise<boolean> {
  if (isSendingRecorded(await tx.eventsOf(stream), { round, commit })) return true;
  const command = { type: "RecordChecksSent", ask, purpose, commit, round } as const;
  const { kind } = await handleCommand(app, tx, systemCommandMeta(app, origin), stream, command);
  return kind === "accepted";
}

export function recordChecksSentOnce(
  app: Application,
  pending: Pick<PendingEffect, "stream" | "origin">,
  sending: SendingOfRound,
): Promise<boolean> {
  return app.store.transaction((tx) => recordChecksSentIn(app, tx, pending, sending));
}

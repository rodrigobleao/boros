import { type Policy, revisitAt, type StreamSnapshot } from "@boros/kernel";
import type { Origin, StoredEvent, WorkTransaction } from "../ports.ts";
import { originOf, stoppedOf } from "./history.ts";
import { logOf } from "./log.ts";
import type { Troubles } from "./troubles.ts";

export type OpenStream = StreamSnapshot & {
  readonly history: readonly StoredEvent[];
  readonly origin: Origin;
};

export async function readOpenStreams(
  tx: Pick<WorkTransaction, "openStreams" | "eventsOf">,
  troubles?: Troubles,
): Promise<OpenStream[]> {
  const open: OpenStream[] = [];
  for (const id of await tx.openStreams()) {
    const { history, state } = await logOf(tx, id, troubles);
    const origin = originOf(history);
    if (origin && state.status !== "inconsistent") open.push({ id, history, state, origin });
  }
  return open;
}

export function willBeTakenUpAgain(history: readonly StoredEvent[], policy: Policy): boolean {
  const stopped = stoppedOf(history);
  return stopped !== undefined && revisitAt(stopped, policy) !== undefined;
}

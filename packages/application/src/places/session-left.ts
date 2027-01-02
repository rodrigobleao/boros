import type { StreamCommand, StreamId } from "@boros/kernel";
import { logOf } from "../log/log.ts";
import type { WorkTransaction } from "../ports.ts";
import { isToldToGiveItsPlace } from "./sessions-to-end.ts";

// why: a reading that was cancelled is asked anew, and not told that it made room for other work; held by "starts a new session when it was cancelled and is taken up again"
export async function keepSessionOfPlaceGiven(
  tx: Pick<WorkTransaction, "eventsOf">,
  stream: StreamId,
  report: StreamCommand,
): Promise<StreamCommand> {
  if (report.type === "ReportRun" || !("session" in report)) return report;
  if (isToldToGiveItsPlace(await logOf(tx, stream))) return report;
  const { session: _, ...withoutSession } = report;
  return withoutSession;
}

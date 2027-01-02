import { withoutTerminalSequences } from "@boros/application";
import type { JobsToldStuck } from "@boros/kernel";
import { MAX_STATUS_DETAIL_CHARS } from "../constants.ts";
import { CHECKS_TOLD_STUCK, describeJobsSeenStuck } from "../history/history-rounds.ts";
import { shortened } from "../shared/format.ts";

export function describeStuckChecks(jobs: JobsToldStuck | undefined): string {
  if (jobs === undefined) return "";
  const told = withoutTerminalSequences(`${CHECKS_TOLD_STUCK}, ${describeJobsSeenStuck(jobs)}`);
  return `, ${shortened(told, MAX_STATUS_DETAIL_CHARS)}`;
}

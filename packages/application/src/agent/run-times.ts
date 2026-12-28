import type { Instant, StreamEvent, StreamState } from "@boros/kernel";
import { logOf } from "../log/log.ts";
import type { Application, StoredEvent } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import { startOfLastDays } from "../shared/last-days.ts";
import { medianOf } from "../shared/median.ts";
import type { RunLimits } from "./run-contract.ts";

export const RUN_TIMES_WINDOW_DAYS = 7;

type EndOfRunThatWorked = Extract<
  StreamEvent,
  { type: "RunSucceeded" | "RunFailed" | "RunOutOfReach" | "RunBlockedOutside" | "RunPastLimit" }
>;

export type RunTimes = {
  readonly limitMs: number;
  readonly runs: number;
  readonly medianMs: number | undefined;
  readonly runsHeldAgainstLimit: number;
  readonly runsPastLimit: number;
};

function endOfRunThatWorked(body: StreamEvent): EndOfRunThatWorked | undefined {
  switch (body.type) {
    case "RunSucceeded":
    case "RunFailed":
    case "RunOutOfReach":
    case "RunBlockedOutside":
    case "RunPastLimit":
      return body;
    default:
      return undefined;
  }
}

function listEndsOfRunsSince(history: readonly StoredEvent[], since: Instant): EndOfRunThatWorked[] {
  return history
    .filter(({ meta }) => meta.occurredAt >= since)
    .map(({ body }) => endOfRunThatWorked(body))
    .filter((end) => end !== undefined);
}

function isDurationKnown({ usage }: EndOfRunThatWorked): boolean {
  return usage.durationMs > 0;
}

export function measureRunTimes(
  histories: readonly (readonly StoredEvent[])[],
  limitMs: number,
  since: Instant,
): RunTimes {
  const ends = histories.flatMap((history) => listEndsOfRunsSince(history, since));
  const heldAgainstLimit = ends.filter((end) => end.type === "RunPastLimit" || isDurationKnown(end));
  const pastLimit = heldAgainstLimit.filter(
    ({ type, usage }) => type === "RunPastLimit" || usage.durationMs >= limitMs,
  );
  return {
    limitMs,
    runs: ends.length,
    medianMs: medianOf(ends.filter(isDurationKnown).map(({ usage }) => usage.durationMs)),
    runsHeldAgainstLimit: heldAgainstLimit.length,
    runsPastLimit: pastLimit.length,
  };
}

function isLogReadWhole(state: StreamState): boolean {
  return state.status !== "inconsistent" || state.event !== undefined;
}

export async function readRunTimesOfProject(
  app: Pick<Application, "clock" | "store" | "troubles">,
  { organization, id: project }: ProjectConfig,
  { timeoutMs }: RunLimits,
): Promise<RunTimes> {
  const since = startOfLastDays(app.clock.now(), RUN_TIMES_WINDOW_DAYS);
  const histories = await app.store.transaction(async (tx) => {
    const readWhole: (readonly StoredEvent[])[] = [];
    for (const stream of await tx.streamsOf({ organization, project })) {
      const { history, state } = await logOf(tx, stream, app.troubles);
      if (isLogReadWhole(state)) readWhole.push(history);
    }
    return readWhole;
  });
  return measureRunTimes(histories, timeoutMs, since);
}

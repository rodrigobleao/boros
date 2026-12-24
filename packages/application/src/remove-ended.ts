import { MS_PER_DAY, type StreamId, type StreamState } from "@boros/kernel";
import { type StreamReading, streamsOf } from "./front.ts";
import type { Application } from "./ports.ts";
import type { ProjectConfig } from "./project.ts";
import { saidBy } from "./troubles.ts";

/**
 * The use case in which the streams that ended long ago lose what their runs and gates left on the
 * disk, their evidence among it, which would otherwise only grow. Which streams and when is decided
 * here, from the log and the policy. The log is the record of a stream, and it is only read here.
 */

/**
 * How many streams one call removes the leftovers of. A stream may have left thousands of files,
 * and removing them holds up the work: a few at a time, and the work goes on between them.
 */
export const REMOVING_AT_ONCE_STREAMS = 5;

/** What one call over a project came to. */
export type Removed = {
  /** The streams whose leftovers were removed by this call. */
  readonly removed: readonly StreamId[];
  /** The due streams that this call tried and that kept their leftovers, for work under way or a failure. */
  readonly kept: readonly StreamId[];
  /** Why each of those kept its leftovers, in words, one entry for each. It stopped nothing. */
  readonly problems: readonly string[];
  /** Whether due streams are left that this call did not try, for the next call. */
  readonly more: boolean;
};

const NOTHING: Removed = { removed: [], kept: [], problems: [], more: false };

type Remover = Pick<Application, "store" | "clock" | "policy" | "underWay" | "leftovers">;

/**
 * Whether a stream ended for good: in the trunk, or cancelled. One parked for any other reason may
 * be taken up again, and one that is inconsistent is for a person to look at, with all it left.
 */
function ended(state: StreamState): boolean {
  return state.status === "merged" || (state.status === "parked" && state.reason === "cancelled");
}

/**
 * Removes the leftovers of the first streams of a project that ended more than the days of the
 * policy ago, counted from the last event of the stream, and whose leftovers are not removed yet:
 * kept, or with a removal that was cut short, which this finishes.
 * With zero days, none ever is. `leaveOut` are streams that an earlier call of the same pass tried
 * already, and that this one does not try again.
 *
 * It is to be called while boros carries out no effect. A stream that still has a run or a round of
 * gates under way, as one that a boros left when it died, keeps its leftovers until that is ended.
 *
 * A boros that died in the middle of a call loses nothing: the leftovers of a stream say it removed
 * only once the removal is whole, so the next call asks again for the ones that are not, and the
 * leftovers finish a removal that was cut short. A stream whose leftovers could not be removed is
 * said and stops nothing.
 */
export async function removeEnded(
  app: Remover,
  project: ProjectConfig,
  leaveOut: ReadonlySet<StreamId> = new Set(),
): Promise<Removed> {
  const days = app.policy.evidence.removeAfterDays;
  if (days === 0) return NOTHING;
  const longAgo = app.clock.now() - days * MS_PER_DAY;
  const old = (await streamsOf(app, project)).filter(
    (reading) => !leaveOut.has(reading.id) && ended(reading.state) && reading.updatedAt < longAgo,
  );
  const due: StreamReading[] = [];
  for (const reading of old) {
    if ((await app.leftovers.statusOf(reading.id)).status !== "removed") due.push(reading);
  }
  const atWork = new Set((await app.underWay.list()).map((work) => work.ref.stream));
  const removed: StreamId[] = [];
  const kept: StreamId[] = [];
  const problems: string[] = [];
  for (const { id } of due.slice(0, REMOVING_AT_ONCE_STREAMS)) {
    if (atWork.has(id)) {
      kept.push(id);
      problems.push(`What the stream ${id} left was not removed: work of the stream is still under way.`);
      continue;
    }
    try {
      await app.leftovers.remove(id, days);
      removed.push(id);
    } catch (failure) {
      kept.push(id);
      problems.push(`What the stream ${id} left was not removed. ${saidBy(failure)}`);
    }
  }
  return { removed, kept, problems, more: due.length > REMOVING_AT_ONCE_STREAMS };
}

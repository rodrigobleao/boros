import { type Instant, MS_PER_DAY, type StreamId } from "@boros/kernel";
import { stoppedOf } from "../log/history.ts";
import { saidBy } from "../log/troubles.ts";
import type { Application, StoredEvent } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import { streamsOf } from "../service/front.ts";

/**
 * The use case in which the streams that stopped for long give back the folders of their
 * workspaces. A workspace with the packages of its project installed is most of a gigabyte, and a
 * parked stream may never be taken up again. Which streams and when is decided here, from the log
 * and the policy. The workspaces do it, so that nothing is lost: a stream that is taken up again
 * finds its folder as it left it.
 */

/** What one pass over a project came to. */
export type Shelved = {
  /** The streams whose workspace is shelved now: the ones that were due, and that nothing kept in their folder. */
  readonly shelved: readonly StreamId[];
  /** What kept a workspace in its folder, in words, one entry for each. It stopped nothing. */
  readonly problems: readonly string[];
};

const NOTHING: Shelved = { shelved: [], problems: [] };

type Shelver = Pick<Application, "store" | "clock" | "policy" | "workspaces" | "underWay">;

function instantOfParkOrDivision(history: readonly StoredEvent[]): Instant | undefined {
  const divided = history.find(({ body }) => body.type === "StreamDivided");
  return divided?.meta.occurredAt ?? stoppedOf(history)?.at;
}

/**
 * It is to be called while boros carries out no effect, so that no order to shelve a workspace
 * meets another order on the same stream. A stream that still has a run or a round of gates under
 * way, as one that a boros left when it died, keeps its folder until that is ended.
 *
 * The order is given again at every pass, also for a stream that is shelved already, which it
 * leaves as it is: a boros that died in the middle of a pass loses nothing, and the next pass ends
 * what it began. A workspace that could not be shelved is said and stops nothing.
 */
export async function shelveParked(app: Shelver, project: ProjectConfig): Promise<Shelved> {
  const days = app.policy.workspaces.shelveAfterDays;
  if (days === 0) return NOTHING;
  const longAgo = app.clock.now() - days * MS_PER_DAY;
  const due = (await streamsOf(app, project)).filter(({ history }) => {
    const at = instantOfParkOrDivision(history);
    return at !== undefined && at < longAgo;
  });
  const atWork = new Set((await app.underWay.list()).map((work) => work.ref.stream));
  const shelved: StreamId[] = [];
  const problems: string[] = [];
  for (const { id } of due) {
    if (atWork.has(id)) {
      problems.push(
        `The workspace of the stream ${id} was not shelved: work of the stream is still under way.`,
      );
      continue;
    }
    try {
      await app.workspaces.shelve(project, id);
      shelved.push(id);
    } catch (failure) {
      problems.push(`The workspace of the stream ${id} was not shelved. ${saidBy(failure)}`);
    }
  }
  return { shelved, problems };
}

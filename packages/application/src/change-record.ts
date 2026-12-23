import type { CommandId, CommitId, StreamId } from "@boros/kernel";
import { recordTextOf } from "./change-text.ts";
import { openingOf } from "./history.ts";
import type { Application } from "./ports.ts";
import type { ProjectConfig } from "./project.ts";
import { saidBy } from "./troubles.ts";

/** A change that is about to enter the trunk, as the forge of its project is asked to record it. */
export type ChangeRecord = {
  readonly stream: StreamId;
  /** The commit that is about to enter the trunk. */
  readonly commit: CommitId;
  /** The branch of the remote that holds that commit, and the branch there that the commit enters. */
  readonly head: string;
  readonly base: string;
  readonly title: string;
  /** What was asked and what judged the change, as Markdown, which is what a forge shows. */
  readonly body: string;
  /**
   * The command that opened the stream. A place where work is asked gives that command an id of
   * its own, and a forge that is also such a place tells by it which request the change answers.
   */
  readonly openedBy: CommandId | undefined;
};

/**
 * The record, at the forge of a project, of each change that enters its trunk: a pull request. It
 * is no gate and nobody approves it: the gates, the checks and the review of boros judged the
 * change before. It says, where the project is read, what entered and why.
 */
export interface ChangeRecords {
  /**
   * Opens the record of a change that is about to enter, from the branch of the remote that holds
   * its commit onto the branch that it enters, and answers where the record can be seen. One stream
   * has one record: asked again for the same stream, as after a crash or when the commit changed,
   * it finds the one that is open and gives it the title and the text it is asked with. It fails
   * when the forge refuses or is away, and whoever asked goes on without the record.
   */
  open(project: ProjectConfig, record: ChangeRecord): Promise<string>;
}

/**
 * Under this name the remote holds what each stream offers there, which is where `Workspaces.offer`
 * puts it. The adapter of git names the branch by itself, and a scenario with real git holds the
 * two names to each other.
 */
const OFFERED_PREFIX = "boros/checks/";

/** The branch of the remote that holds what a stream offered there. */
export function offeredBranchOf(stream: StreamId): string {
  return `${OFFERED_PREFIX}${stream}`;
}

/**
 * Records at the forge the change that a stream is about to take into the trunk, for a project
 * that asks for it. The verified commit is taken to the branch of the stream at the remote, and
 * the record is opened from there onto the trunk of the remote. When the trunk then takes that
 * commit, the forge sees for itself that the change is in.
 *
 * Nothing waits for the record and nothing depends on it. A remote or a forge that fails is said
 * as a trouble, and the stream goes on to the trunk all the same.
 */
export async function recordChange(
  app: Pick<Application, "store" | "workspaces" | "records" | "troubles">,
  project: ProjectConfig,
  stream: StreamId,
  verified: CommitId,
): Promise<void> {
  if (project.pullRequests === undefined) return;
  const history = await app.store.transaction((tx) => tx.eventsOf(stream));
  const about = `the record of the stream ${stream} at the forge`;
  try {
    await app.workspaces.offer(project, stream, verified);
    await app.records.open(project, {
      stream,
      commit: verified,
      head: offeredBranchOf(stream),
      base: project.remote?.branch ?? project.trunk,
      ...recordTextOf(project, stream, history),
      openedBy: openingOf(history),
    });
    app.troubles.tell(about, []);
  } catch (failure) {
    app.troubles.tell(about, [
      `The change of the stream ${stream} goes on to the trunk, and its record at the forge could not be opened or brought up to date. ${saidBy(failure)}`,
    ]);
  }
}

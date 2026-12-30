import {
  ABSENT,
  type CommandId,
  type CommitId,
  evolve,
  isRefusalThereClashWithTrunk,
  type ParkReason,
  type Place,
  PlaceSchema,
  type StreamId,
  type StreamState,
} from "@boros/kernel";
import { openingOf, stateOf } from "../log/history.ts";
import { type SubjectOfTrouble, saidBy, subjectThatEnded } from "../log/troubles.ts";
import type { Application, StoredEvent } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import { recordTextOf } from "./change-text.ts";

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
   * its commit onto the branch that it enters, and answers where the record can be seen: the address
   * of its page as the forge gave it, and the number it has there when it has one. One stream
   * has one record: asked again for the same stream, as after a crash or when the commit changed,
   * it finds the one that is open and gives it the title and the text it is asked with. A record
   * that was closed is opened again when the forge allows that, and otherwise a new one is opened
   * and the first one is kept, closed, as it was. It fails when the forge refuses or is away, and
   * whoever asked goes on without the record.
   */
  open(project: ProjectConfig, record: ChangeRecord): Promise<Place>;
  /**
   * Closes the open record of the stream whose commits the branch `head` of the remote holds, with
   * a sentence that says why the change will not enter. When none is open, because none was opened,
   * or it was closed already, or its change entered, it does nothing. Asked again, it gives the same
   * result. It fails when the forge refuses or is away.
   */
  close(project: ProjectConfig, head: string, reason: string): Promise<void>;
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

/** What the troubles of the record of a stream are told under, from its opening to its closing. */
function subjectOfRecordAtForge(stream: StreamId): SubjectOfTrouble {
  return subjectThatEnded(`the record of the stream ${stream} at the forge`);
}

/**
 * Records at the forge the change that a stream is about to take into the trunk, for a project
 * that asks for it. The verified commit is taken to the branch of the stream at the remote, and
 * the record is opened from there onto the trunk of the remote. When the trunk then takes that
 * commit, the forge sees for itself that the change is in.
 *
 * Nothing waits for the record and nothing depends on it. A remote or a forge that fails is said
 * as a trouble, and the stream goes on to the trunk all the same.
 *
 * It answers where the record is seen, for the log to keep: the forge is not taken on trust, and a
 * place that is no address of the web is said as a trouble and answered as none. Nothing, too,
 * when there is no record.
 */
export async function recordChange(
  app: Pick<Application, "store" | "workspaces" | "records" | "troubles">,
  project: ProjectConfig,
  stream: StreamId,
  verified: CommitId,
): Promise<Place | undefined> {
  if (project.pullRequests === undefined) return undefined;
  const history = await app.store.transaction((tx) => tx.eventsOf(stream));
  const subject = subjectOfRecordAtForge(stream);
  try {
    await app.workspaces.offer(project, stream, verified);
    const answered = await app.records.open(project, {
      stream,
      commit: verified,
      head: offeredBranchOf(stream),
      base: project.remote?.branch ?? project.trunk,
      ...recordTextOf(project, stream, history),
      openedBy: openingOf(history),
    });
    const seen = PlaceSchema.safeParse(answered);
    app.troubles.tell(
      subject,
      seen.success
        ? []
        : [
            `The record of the change of the stream ${stream} is open at the forge, and where it is seen is not kept: the forge named a place that is no address of the web.`,
          ],
    );
    return seen.data;
  } catch (failure) {
    app.troubles.tell(subject, [
      `The change of the stream ${stream} goes on to the trunk, and its record at the forge could not be opened or brought up to date. ${saidBy(failure)}`,
    ]);
    return undefined;
  }
}

/** What every sentence that closes a record starts with: the record says what will not happen. */
const WILL_NOT_ENTER = "boros will not take this change into the trunk:";

const WHY_PARKED: Readonly<Record<ParkReason, string>> = {
  attempts_exhausted: "the work on one of its steps failed as many times as it may.",
  runs_without_turn: "the runs of its agent kept ending before the agent had a turn.",
  vendor_refused_request:
    "the vendor of its agent refused the request of boros as invalid, twice at one step, which says nothing of the work.",
  out_of_reach: "the only work left in one of its steps is outside what a run may change.",
  could_not_run: "one of its gates, or a command of its setup, could not run, so its work was not judged.",
  blocked_outside:
    "a run of one of its steps said that what stops it is outside its folder: boros, the machine or the setup.",
  conflict: "the trunk refused the change because other work changed the same lines first.",
  broken_after_rebase: "put on top of the trunk as it is now, the change no longer passes its gates.",
  effect_failed: "a part of the work that boros carries out kept failing, so the stream stopped.",
  budget_exhausted:
    "an older boros stopped the stream at a limit on what one could spend, which boros no longer has.",
  ended_by_analyst: "the stream spent more than was forecast, and the analyst that read it said to end it.",
  planning_failed: "the work could not be planned.",
  review_not_converging: "its reviews kept finding problems, round after round.",
  review_failed: "its review could not be carried out.",
  needs_authorization: "the change is riskier than its request lets in, and nobody let it in.",
  cancelled: "whoever answers for the work told the stream to stop.",
  after_ended: "a stream that it was to come after will not enter the trunk.",
};

export function describeParkReason(reason: ParkReason): string {
  return WHY_PARKED[reason];
}

/** The sentence that closes the record of a stream parked for a reason. */
export function closingOf(reason: ParkReason): string {
  return `${WILL_NOT_ENTER} ${describeParkReason(reason)}`;
}

/**
 * Why a parked stream is parked, as its record says it. A stream that is parked while the trunk is
 * asked to take it was refused by the trunk, for a clash, unless taking it kept failing: the
 * ladder names a reason of its own for a stream with no try left, but the record says the clash.
 */
function parkedFor(state: Extract<StreamState, { status: "parked" }>): ParkReason {
  const refused = state.at.status === "integrating" && state.reason !== "effect_failed";
  const clashed = state.reason === "attempts_exhausted" && isRefusalThereClashWithTrunk(state.at);
  return refused || clashed ? "conflict" : state.reason;
}

/** Whether the trunk was ever asked to take a stream, which is when its record is opened. */
function wasOffered(history: readonly StoredEvent[]): boolean {
  let state: StreamState = ABSENT;
  for (const event of history) {
    state = evolve(state, event.body);
    if (state.status === "integrating") return true;
  }
  return false;
}

/**
 * Closes at the forge the record of a stream that is over without being in the trunk, for a
 * project that asks for records, with a sentence that says why. A stream that the trunk was never
 * asked to take has no record, and the forge is not asked. Like the opening, it stops nothing: a
 * forge that fails is said as a trouble, and the stream stays as it is.
 */
export async function closeRecord(
  app: Pick<Application, "records" | "troubles">,
  project: ProjectConfig,
  stream: StreamId,
  history: readonly StoredEvent[],
): Promise<void> {
  if (project.pullRequests === undefined) return;
  const state = stateOf(history);
  if (state.status !== "parked" || !wasOffered(history)) return;
  const subject = subjectOfRecordAtForge(stream);
  try {
    await app.records.close(project, offeredBranchOf(stream), closingOf(parkedFor(state)));
    app.troubles.tell(subject, []);
  } catch (failure) {
    app.troubles.tell(subject, [
      `The stream ${stream} is parked, and its record at the forge could not be closed. ${saidBy(failure)}`,
    ]);
  }
}

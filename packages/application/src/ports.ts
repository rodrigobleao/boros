import type {
  AddedLine,
  Change,
  CommandId,
  CommandMeta,
  CommitId,
  Effect,
  EffectId,
  EventMeta,
  GateOutcome,
  Instant,
  IntegrationOutcome,
  OrganizationId,
  Policy,
  ProjectId,
  StartConditions,
  StreamCommand,
  StreamEvent,
  StreamId,
} from "@boros/kernel";
import type { Candidate } from "./candidate.ts";
import type { ChangeRecords } from "./change-record.ts";
import type { Examinable } from "./checkup.ts";
import type { Cursor, PlacedEvent } from "./cursor.ts";
import type { Inbox } from "./inbox.ts";
import type { InstallationRecordKeeper } from "./installation.ts";
import type { Look } from "./look.ts";
import type { Notice } from "./notice.ts";
import type { Container, GateSpec, ProjectConfig, ProjectDirectory } from "./project.ts";
import type { Quotas } from "./quota.ts";
import type { AskStepsThatWroteLines } from "./refused-lines.ts";
import type { RemoteChecks } from "./remote-checks.ts";
import type { EffectRef, Isolation, RunReport, RunRequest } from "./run-contract.ts";
import type { Troubles } from "./troubles.ts";

/** The clock, as a port: the application asks for the time and never reads it by itself. */
export interface Clock {
  now(): Instant;
}

/**
 * The free space of the volume that holds the data folder, as a port: the application asks for it
 * and never reads the machine by itself.
 */
export interface Disk {
  /**
   * How many bytes of that volume boros may still write: a whole number, never negative. It reads,
   * changes nothing, and may be asked again at any time. It fails when the reading fails.
   */
  freeBytes(): Promise<number>;
}

/**
 * A source of ids. `next` gives one that was never given before. `of` gives the id of a text: the
 * same for the same text, in this process and in any other, and another for another text. The
 * application computes no digest, so an id that has to be found again comes from here.
 */
export interface IdSource {
  next(): string;
  of(text: string): string;
}

export type StoredEvent = {
  readonly meta: EventMeta;
  readonly body: StreamEvent;
};

/** The organization and the project a stream belongs to. */
export type Origin = {
  readonly organization: OrganizationId;
  readonly project: ProjectId;
};

/** An effect that was recorded and still waits to be carried out. */
export type PendingEffect = {
  readonly id: EffectId;
  readonly stream: StreamId;
  readonly origin: Origin;
  readonly effect: Effect;
  /**
   * The instant before which the effect is not tried again, because its last try failed. It is no
   * part of the effect: the kernel never sees it, and an effect that never failed has none.
   */
  readonly retryAt?: Instant;
};

/** A command as the store keeps it: who asked, of which stream, what kind of thing, and what came of it. */
export type RecordedCommand = {
  readonly meta: CommandMeta;
  readonly stream: StreamId;
  readonly type: StreamCommand["type"];
  readonly disposition: "accepted" | "rejected" | "refused";
};

/** A value that is there already, or that has to be waited for: a store may be a file, or another machine. */
export type Awaitable<Value> = Value | Promise<Value>;

/** What the application may do to the store inside one transaction. */
export interface WorkTransaction extends InstallationRecordKeeper {
  hasCommand(id: CommandId): Awaitable<boolean>;
  recordCommand(command: RecordedCommand): Awaitable<void>;
  /**
   * The events of a stream, in order. Empty when the stream does not exist. When one of them is no
   * event that this program reads, the reading fails with `UnreadableLog`, which carries the ones
   * before it: `logOf` reads a stream so that this stops no other.
   */
  eventsOf(stream: StreamId): Awaitable<StoredEvent[]>;
  /**
   * Adds events at the end of their streams. Refuses a sequence number that is already taken. A
   * stream that gets an event is open, until `setOpen` says otherwise: a stream that is wrongly
   * taken for open is read once more, and one wrongly taken for ended would never move again.
   */
  append(events: readonly StoredEvent[]): Awaitable<void>;
  /**
   * Says whether a stream is open: whether boros may still do something for it with no word from
   * outside. The store keeps the answer beside the events and never reads an event to tell. The
   * application says it in the transaction that appends the events of the stream, from the state
   * that they give, and after it, so the two are recorded together or not at all. Of a stream with
   * no event nothing is kept.
   */
  setOpen(stream: StreamId, open: boolean): Awaitable<void>;
  /**
   * The streams that are open, in the order they were created. Reading them costs what they are,
   * however many streams ended before: it is what the work reads again and again.
   */
  openStreams(): Awaitable<StreamId[]>;
  enqueue(effects: readonly PendingEffect[]): Awaitable<void>;
  /**
   * The effects that still wait to be carried out, the oldest first. One that cannot be read is
   * left out, since nothing could carry it out: what it would say is in the events of its stream,
   * whose log is then told as one that cannot be read.
   */
  pendingEffects(): Awaitable<PendingEffect[]>;
  completeEffect(id: EffectId): Awaitable<void>;
  /** Notes that carrying out the effect failed, and answers how many times it has failed so far. */
  countEffectFailure(id: EffectId): Awaitable<number>;
  /**
   * Records the instant before which a pending effect is not tried again, in place of any earlier
   * one. The effect stays pending, and one that was completed stays completed.
   */
  postponeEffect(id: EffectId, until: Instant): Awaitable<void>;
  /**
   * Every stream, in the order they were created: for a copy or a check of the whole store. The
   * work does not read it, since it grows with every stream that ended.
   */
  streams(): Awaitable<StreamId[]>;
  /** The streams of one project, in the order they were created. */
  streamsOf(origin: Origin): Awaitable<StreamId[]>;
  /**
   * The events of one project after a cursor, in the order they were recorded across its streams,
   * at most `limit`. One of them that cannot be read is left out, and the ones after it are given:
   * whoever follows the log is not held at it for ever, and `eventsOf` says of its stream that it
   * is there.
   */
  eventsAfter(origin: Origin, after: Cursor, limit: number): Awaitable<PlacedEvent[]>;
  /** The cursor of the last event that was recorded, of any project. The start of the log when there is none. */
  lastCursor(): Awaitable<Cursor>;
  /**
   * Records a run of a look at a project, apart from the events: a look is no stream. A look whose
   * run is recorded already for the same organization and project changes nothing and does not
   * fail, since an operation may run twice after a crash.
   */
  recordLook(look: Look): Awaitable<void>;
  /**
   * The looks of one project, in the order they were recorded. One that cannot be read is left
   * out, and the ones after it are given, as `eventsAfter` does with an event.
   */
  looksOf(origin: Origin): Awaitable<Look[]>;
}

/**
 * The store of the work: commands received, the log of events and the effects to carry out.
 * Everything the application writes in one transaction is recorded together or not at all, and one
 * transaction never sees another half done: each one waits for the one before.
 */
export interface WorkStore {
  transaction<Value>(work: (tx: WorkTransaction) => Awaitable<Value>): Promise<Value>;
  close(): Awaitable<void>;
}

/** A folder where a stream is worked on, checked out on the stream's own branch. */
export type WorkspaceRef = {
  readonly stream: StreamId;
  readonly path: string;
};

export type SealLabel = {
  /**
   * The ask of the stream that this seal answers. Asked again under the same number, as after a
   * crash, the step is committed once. A later run of the same step and attempt has another number.
   */
  readonly ask: number;
  readonly step: number;
  readonly attempt: number;
  readonly title: string;
  /**
   * Who did the work, for the record that the commit carries: the runtime and its model, and the
   * held route that it stood in for, when the work went to the route used while its own was held.
   */
  readonly madeBy?: string | undefined;
  // why: no agent writes the commit message, so the workspace ends it with these lines, read from the intent: last of all, once each, each on a line of its own; held by "ends the message with them, once each and each on a line of its own, in their order, the same when sealed twice"
  readonly issueReferencesAskedByIntent?: readonly string[] | undefined;
};

/** A line that still starts with a conflict mark of git: in which file, at which line from 1, and what it says. */
export type MarkLeft = {
  readonly path: string;
  readonly line: number;
  readonly text: string;
};

/**
 * The workspaces of streams and their way into the trunk. Every operation may be repeated after a
 * crash and gives the same answer, so an effect that ran twice leaves the same result as once.
 */
export interface Workspaces {
  /** A clean workspace on the branch of the stream: created if missing, loose changes discarded. */
  prepare(project: ProjectConfig, stream: StreamId): Promise<WorkspaceRef>;
  clearAndKeepReviewed(project: ProjectConfig, stream: StreamId, reviewed: CommitId): Promise<void>;
  /**
   * The workspace for a run that goes on from the last one: created if missing, nothing discarded.
   * A replanting that began and did not end is done again first: it left nothing of a run to keep.
   */
  reopen(project: ProjectConfig, stream: StreamId): Promise<WorkspaceRef>;
  /**
   * The workspace with the work of the stream put on top of the trunk as it is now, as changes that
   * no commit holds yet: for a stream that the trunk refused because other work changed the same
   * lines first. Where both changed the same lines the file holds both versions, marked, for an
   * agent to settle, unless the project names it in `generated`: such a file takes the version of
   * the trunk, or is gone when the trunk removed it, and is not left marked. Asked again, as after a
   * crash, it is done again from the same work.
   */
  replant(project: ProjectConfig, stream: StreamId): Promise<WorkspaceRef>;
  /**
   * The lines that still start with a conflict mark of git, in the files that the last replanting
   * of this step left marked, and in no other file. Nothing when this step was not replanted or
   * nothing clashed. It changes nothing and can be asked again.
   */
  marksLeft(project: ProjectConfig, stream: StreamId): Promise<MarkLeft[]>;
  /** The workspace as the last run left it. It has to exist. */
  locate(project: ProjectConfig, stream: StreamId): Promise<WorkspaceRef>;
  trunkCommitUnder(project: ProjectConfig, stream: StreamId): Promise<CommitId>;
  /**
   * Takes the candidate of a round of gates: what the workspace of the stream holds now, as a
   * commit that is part of no branch, and the patch of what it changes. The round reads nothing
   * else, and sealing commits it. Asked again for the same round, as after a crash, it answers the
   * same candidate whatever was written in the workspace since. A new round takes a new one.
   * A workspace that holds what boros commits for nobody, as a repository that a run made inside
   * it, gives none: it throws `CandidateRefused`, with words for whoever worked there.
   */
  candidate(project: ProjectConfig, stream: StreamId, round: EffectId): Promise<Candidate>;
  added(project: ProjectConfig, stream: StreamId, candidate: CommitId): Promise<AddedLine[]>;
  /**
   * The candidate that is kept of the stream: the one that its last round of gates took, whatever
   * was written in the workspace since. Nothing when none is, as after a seal. It changes nothing.
   */
  keptCandidate(project: ProjectConfig, stream: StreamId): Promise<CommitId | undefined>;
  /**
   * Takes the candidate that is kept anew, for another round: the same files, whatever was written
   * in the workspace since, as a commit that was not judged yet. It takes the place of the one
   * before, so it is what sealing commits. Asked again for the same round, it answers the same
   * commit. With none kept, its files are the ones that the workspace holds.
   */
  renewCandidate(project: ProjectConfig, stream: StreamId, round: EffectId): Promise<CommitId>;
  /**
   * Writes the files of a candidate of the stream into a folder of its own, and answers that
   * folder. The workspace is not read for it. Asked again, the folder is written again.
   */
  export(project: ProjectConfig, stream: StreamId, candidate: CommitId): Promise<string>;
  /**
   * The candidate as it would be in the trunk as it is now, read from the remote first: itself
   * when the trunk is under it or when the two clash, which is for the integration to tell, and
   * otherwise one commit on top of the trunk with the files of both. Nothing here changes, and the
   * same candidate on the same trunk is the same commit, also when it is asked again.
   */
  onTrunk(project: ProjectConfig, stream: StreamId, candidate: CommitId): Promise<CommitId>;
  hasFilesPassedByRemoteChecks(project: ProjectConfig, stream: StreamId, commit: CommitId): Promise<boolean>;
  keepFilesPassedByRemoteChecks(project: ProjectConfig, stream: StreamId, commit: CommitId): Promise<void>;
  trunkHead(project: ProjectConfig): Promise<CommitId>;
  trunkFile(project: ProjectConfig, path: string, commit?: CommitId): Promise<string | undefined>;
  /**
   * Takes a commit of the stream to the remote of the project, on a branch of its own there that is
   * no part of the trunk: for the checks that run there, and for the record of a change that is
   * about to enter. A later one takes the place of the one before, and it may be repeated.
   */
  offer(project: ProjectConfig, stream: StreamId, candidate: CommitId): Promise<void>;
  /**
   * Commits the candidate of the last round of gates as one commit that boros makes, with a commit
   * that the run made by itself folded in, and answers the commit the branch is at. What was written
   * since the candidate was taken is discarded. With none kept, it commits what the workspace holds.
   */
  seal(project: ProjectConfig, stream: StreamId, label: SealLabel): Promise<CommitId>;
  /** What the commit `head` of the stream changed since it left the trunk: the files, and how many lines. */
  changes(project: ProjectConfig, stream: StreamId, head: CommitId): Promise<Change>;
  pathsChangedByStep(project: ProjectConfig, stream: StreamId, step: number): Promise<string[]>;
  stepsThatWroteLines: AskStepsThatWroteLines;
  /**
   * Takes the stream into the trunk, or says why it could not. Only `verified`, the commit that
   * passed the gates, may enter. If the branch is at another commit, for example because a process
   * died right after rebasing it, the answer is `rebased` and the gates run again. A stream that
   * entered gives its workspace back: it never works again, and can no longer be located.
   */
  integrate(project: ProjectConfig, stream: StreamId, verified: CommitId): Promise<IntegrationOutcome>;
  /**
   * Gives back the folder of the workspace of a stream that stopped for long, and loses nothing: what
   * the folder held that sealing would commit is kept, and every other operation that needs the folder
   * brings it back first, as it was, with what no commit holds still loose. What the project ignores
   * is not kept, as the packages that its setup installs. A stream that is shelved or has no workspace
   * is left as it is. It fails, and changes nothing, for a workspace where something is at work.
   */
  shelve(project: ProjectConfig, stream: StreamId): Promise<void>;
}

/**
 * What starts a run, or finds one that already started. A run costs time and money, so one that
 * is found is waited for instead of being carried out again. What carries it out, an agent of a
 * vendor or a script, is a `VendorRuntime`.
 */
export interface AgentRuntime {
  /**
   * The report of a run that already started: at once if it finished, or when it finishes if it
   * is still running. Nothing when the run never started or left no report, and so has to start.
   * It fails, and does not answer nothing, when the run left a report that cannot be read: the run
   * was carried out, and answering nothing would start it again and pay it twice.
   */
  resume(run: EffectRef): Promise<RunReport | undefined>;
  /** Carries out the run in its workspace, and answers when it ends. */
  start(request: RunRequest): Promise<RunReport>;
}

/** How to work, by kind of run: short texts that the owner may tune, given to the agent as they are. */
export type Skills = {
  readonly plan: string;
  readonly implement: string;
  readonly review: string;
  /** How to propose what boros improves by itself, from what it measured. */
  readonly propose: string;
  readonly diagnose: string;
};

/**
 * The variable in which every gate of a stream finds the file that holds the change of the stream.
 * It is part of what boros promises to the commands of a project, so it does not change lightly.
 */
export const PATCH_VARIABLE = "BOROS_PATCH";

export type GateRequest = {
  /** The effect that asked for the gates. Asked again under the same name, they are not run twice. */
  readonly ref: EffectRef;
  readonly workspace: WorkspaceRef;
  readonly repository: ProjectConfig["repository"];
  readonly gates: readonly GateSpec[];
  /** Variables of the project that every command gets. */
  readonly environment: Readonly<Record<string, string>>;
  /**
   * Present when the gates run in a container and not in the workspace: the container of the
   * project, and the folder that holds the files of the stream as sealing would commit them.
   */
  readonly inContainer?: { readonly container: Container; readonly tree: string };
  /**
   * The file that holds what the stream changes compared with the trunk, as a patch. Every gate is
   * told where it is, so that one may judge the change and not the whole project: only the lines
   * that changed, for example. Absent for the commands that only make a workspace ready.
   */
  readonly patch?: string;
};

/** Runs the gates of a project on a workspace, and keeps what each one printed as evidence. */
export interface GateRunner {
  run(request: GateRequest): Promise<GateOutcome>;
}

/**
 * Something that boros started outside itself for a stream: a session of an agent, or a round of
 * gates. It is named by the effect that asked for it.
 */
export type Work = {
  readonly kind: "run" | "gates";
  readonly ref: EffectRef;
};

/** What goes on outside boros on behalf of the streams, and the way to end it. */
export interface UnderWay {
  /**
   * Ends a piece of work for good: what runs is ended with everything it started, and what has not
   * started never will. It may be asked twice, and of work that never existed.
   */
  stop(work: Work): Promise<void>;
  /** Everything that is under way right now, whoever started it. */
  list(): Promise<Work[]>;
}

/**
 * Tells the outside that a stream is over. A notice may be delivered more than once, and carries an
 * id so that whoever receives it can tell. A project that wants no notices gets none.
 */
export interface Notifier {
  announce(project: ProjectConfig, notice: Notice): Promise<void>;
}

/** What a map of a project is asked with. */
export type CodeMapRequest = {
  readonly project: ProjectConfig;
  /** The folder that holds the project as its stream has it now. */
  readonly workspace: WorkspaceRef;
  /**
   * The most characters that the map may have. What does not fit is left out, and a map that does
   * not fit always says that it was cut. When the size cannot hold even that, the map is the empty
   * text, which means no map.
   */
  readonly maxChars: number;
};

/**
 * Makes the map of a project: a short text that says what the project holds and where, so that an
 * agent finds its way without reading it all. A program makes it from the workspace as it is at
 * that moment, with no model, and the same files give the same text. Making it changes nothing, so
 * it may be asked again after a crash. It fails when the map cannot be made.
 */
export interface CodeMap {
  describe(request: CodeMapRequest): Promise<string>;
}

/** Everything the use cases need. The entry point builds it once, with real adapters. */
export type Application = {
  readonly store: WorkStore;
  readonly clock: Clock;
  readonly ids: IdSource;
  readonly policy: Policy;
  readonly startConditions?: StartConditions;
  readonly projects: ProjectDirectory;
  readonly runtime: AgentRuntime;
  readonly workspaces: Workspaces;
  readonly gates: GateRunner;
  /** The runs and the gates that are under way, to end the ones a stream no longer waits for. */
  readonly underWay: UnderWay;
  readonly notifier: Notifier;
  /** Makes the map of a project for whoever plans a request of it, when the project asks for one. */
  readonly codeMap: CodeMap;
  /** The place outside boros where work is asked of the projects. */
  readonly inbox: Inbox;
  /** The checks of a project that run where its remote is. */
  readonly checks: RemoteChecks;
  /** The record, at the forge of a project, of each change that enters its trunk. */
  readonly records: ChangeRecords;
  /** Where boros says what went wrong and stopped no work. */
  readonly troubles: Troubles;
  /** How much of the plan of each runtime is used. */
  readonly quotas: Quotas;
  /** How much room is left on the disk of the data folder. */
  readonly disk: Disk;
  readonly skills: Skills;
  /** What every run may touch besides its own workspace. */
  readonly isolation: Isolation;
  /** The parts of the installation that can look at themselves, in the order their findings are told. */
  readonly parts: readonly Examinable[];
};

import type {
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
  RunOutcome,
  StreamEvent,
  StreamId,
} from "@boros/kernel";
import type { GateSpec, ProjectConfig } from "./project.ts";

/** The clock, as a port: the application asks for the time and never reads it by itself. */
export interface Clock {
  now(): Instant;
}

/** A source of new ids. Each call gives one that was never given before. */
export interface IdSource {
  next(): string;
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
};

export type CommandDisposition = "accepted" | "rejected" | "refused";

/** What the application may do to the store inside one transaction. */
export interface WorkTransaction {
  hasCommand(id: CommandId): boolean;
  recordCommand(meta: CommandMeta, stream: StreamId, disposition: CommandDisposition): void;
  /** The events of a stream, in order. Empty when the stream does not exist. */
  eventsOf(stream: StreamId): StoredEvent[];
  /** Adds events at the end of their streams. Refuses a sequence number that is already taken. */
  append(events: readonly StoredEvent[]): void;
  enqueue(effects: readonly PendingEffect[]): void;
  oldestPendingEffect(): PendingEffect | undefined;
  completeEffect(id: EffectId): void;
  /** Notes that carrying out the effect failed, and answers how many times it has failed so far. */
  countEffectFailure(id: EffectId, why: string): number;
  /** Every stream, in the order they were created. */
  streams(): StreamId[];
}

/**
 * The store of the work: commands received, the event log and the effects to carry out.
 * Everything the application writes in one transaction is recorded together or not at all.
 */
export interface WorkStore {
  transaction<Value>(work: (tx: WorkTransaction) => Value): Value;
  close(): void;
}

/** A folder where a stream is worked on, checked out on the stream's own branch. */
export type WorkspaceRef = {
  readonly stream: StreamId;
  readonly path: string;
};

export type SealLabel = {
  readonly step: number;
  readonly attempt: number;
  readonly title: string;
};

/**
 * The workspaces of streams and their way into the trunk. Every operation may be repeated after a
 * crash and gives the same answer, so an effect that ran twice leaves the same result as once.
 */
export interface Workspaces {
  /** A clean workspace on the branch of the stream: created if missing, loose changes discarded. */
  prepare(project: ProjectConfig, stream: StreamId): Promise<WorkspaceRef>;
  /** The workspace as the last run left it. */
  locate(project: ProjectConfig, stream: StreamId): Promise<WorkspaceRef>;
  /** Commits what the run changed, and answers the commit the branch is at. */
  seal(project: ProjectConfig, stream: StreamId, label: SealLabel): Promise<CommitId>;
  /**
   * Takes the stream into the trunk, or says why it could not. Only `verified`, the commit that
   * passed the gates, may enter. If the branch is at another commit, for example because a process
   * died right after rebasing it, the answer is `rebased` and the gates run again.
   */
  integrate(project: ProjectConfig, stream: StreamId, verified: CommitId): Promise<IntegrationOutcome>;
}

export type RunRequest = {
  readonly workspace: WorkspaceRef;
  readonly step: number;
  readonly attempt: number;
  readonly title: string;
  readonly instructions: string;
};

/** Something that carries out a step in a workspace: an agent of a vendor, or a script. */
export interface AgentRuntime {
  execute(request: RunRequest): Promise<RunOutcome>;
}

export type GateRequest = {
  readonly workspace: WorkspaceRef;
  readonly gates: readonly GateSpec[];
};

export interface GateRunner {
  run(request: GateRequest): Promise<GateOutcome>;
}

export interface ProjectDirectory {
  find(id: ProjectId): ProjectConfig | undefined;
}

/** Everything the use cases need. The entry point builds it once, with real adapters. */
export type Application = {
  readonly store: WorkStore;
  readonly clock: Clock;
  readonly ids: IdSource;
  readonly policy: Policy;
  readonly projects: ProjectDirectory;
  readonly runtime: AgentRuntime;
  readonly workspaces: Workspaces;
  readonly gates: GateRunner;
};

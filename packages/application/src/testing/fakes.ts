import {
  type CommitId,
  CommitIdSchema,
  type GateOutcome,
  InstantSchema,
  type IntegrationOutcome,
  NO_USAGE,
  type Policy,
  PolicySchema,
  type RunUsage,
  type StreamId,
} from "@boros/kernel";
import type {
  AgentRuntime,
  Application,
  Clock,
  GateRequest,
  GateRunner,
  IdSource,
  ProjectDirectory,
  SealLabel,
  WorkStore,
  WorkspaceRef,
  Workspaces,
} from "../ports.ts";
import { type ProjectConfig, ProjectConfigSchema } from "../project.ts";
import {
  type EffectRef,
  IsolationSchema,
  type RunEnding,
  type RunReport,
  type RunRequest,
} from "../run-contract.ts";
import { MemoryStore } from "./memory-store.ts";

/** A clock that advances one millisecond each time it is read, so every reading is different and repeatable. */
export function tickingClock(startMs = 1_000): Clock {
  let nowMs = startMs;
  return { now: () => InstantSchema.parse(nowMs++) };
}

/** A clock that a test moves by hand, for what depends on how much time went by. */
export function handClock(startMs = 1_000): Clock & { advance: (ms: number) => void } {
  let nowMs = startMs;
  return {
    now: () => InstantSchema.parse(nowMs),
    advance: (ms) => {
      nowMs += ms;
    },
  };
}

export function sequentialIds(prefix = "id"): IdSource {
  let last = 0;
  return { next: () => `${prefix}-${++last}` };
}

/** The defaults of the policy, with a runtime that exists only in tests. */
export const TEST_POLICY: Policy = PolicySchema.parse({ routes: { implement: { runtime: "fake" } } });

export const TEST_PROJECT: ProjectConfig = ProjectConfigSchema.parse({
  id: "shop",
  organization: "acme",
  repository: "/repositories/shop.git",
  gates: [{ name: "tests", command: ["run-the-tests"] }],
});

export function directoryOf(...projects: ProjectConfig[]): ProjectDirectory {
  return { find: (id) => projects.find((project) => project.id === id) };
}

/** `dirty` means the last run left changes that no commit holds yet. Sealing twice commits once. */
type Workspace = { head: CommitId; dirty: boolean };

/**
 * A world in memory behind the three ports that carry out effects. Like the real adapters, every
 * operation may be repeated and gives the same answer. Tests can script what a run, a gate or the
 * trunk answers, and read what was asked in `log`, `requests` and `opened`.
 */
export class FakeWorld implements AgentRuntime, Workspaces, GateRunner {
  readonly log: string[] = [];
  /** Every run that was started, as it was asked for. */
  readonly requests: RunRequest[] = [];
  /** Every round of gates, as it was asked for. */
  readonly rounds: GateRequest[] = [];
  /** How each workspace was opened for a run: `prepare` discards loose work, `reopen` keeps it. */
  readonly opened: string[] = [];
  trunk: CommitId = FakeWorld.commit(0);
  onRun: (request: RunRequest) => RunEnding | Promise<RunEnding> = () => ({
    kind: "succeeded",
    summary: "done",
  });
  onGates: (request: GateRequest) => GateOutcome = () => ({ kind: "passed" });
  onIntegrate: (stream: StreamId) => IntegrationOutcome | undefined = () => undefined;
  /** What every run consumes. */
  usage: RunUsage = { ...NO_USAGE, inputTokens: 1_000, outputTokens: 100, costMicroUsd: 10_000, turns: 3 };
  /** Whether a run that ended is found again, as with a runtime that keeps its reports on disk. */
  remembers = true;
  private commits = 0;
  private readonly workspaces = new Map<StreamId, Workspace>();
  private readonly reports = new Map<string, RunReport>();

  static commit(n: number): CommitId {
    return CommitIdSchema.parse(n.toString(16).padStart(40, "0"));
  }

  private workspace(stream: StreamId): Workspace {
    const existing = this.workspaces.get(stream);
    if (existing) return existing;
    const created = { head: this.trunk, dirty: false };
    this.workspaces.set(stream, created);
    return created;
  }

  async prepare(_project: ProjectConfig, stream: StreamId): Promise<WorkspaceRef> {
    this.workspace(stream).dirty = false;
    this.opened.push(`prepare ${stream}`);
    return { stream, path: `memory://${stream}` };
  }

  async reopen(_project: ProjectConfig, stream: StreamId): Promise<WorkspaceRef> {
    this.workspace(stream);
    this.opened.push(`reopen ${stream}`);
    return { stream, path: `memory://${stream}` };
  }

  async locate(_project: ProjectConfig, stream: StreamId): Promise<WorkspaceRef> {
    return { stream, path: `memory://${stream}` };
  }

  async resume(run: EffectRef): Promise<RunReport | undefined> {
    return this.remembers ? this.reports.get(run.id) : undefined;
  }

  async start(request: RunRequest): Promise<RunReport> {
    this.log.push(`run ${request.workspace.stream} step ${request.step} attempt ${request.attempt}`);
    this.requests.push(request);
    this.workspace(request.workspace.stream).dirty = true;
    const ending = await this.onRun(request);
    const report = {
      ending,
      usage: this.usage,
      session: `session-of-${request.run.id}`,
    };
    this.reports.set(request.run.id, report);
    return report;
  }

  async run(request: GateRequest): Promise<GateOutcome> {
    this.log.push(`gates ${request.workspace.stream}`);
    this.rounds.push(request);
    return this.onGates(request);
  }

  async seal(_project: ProjectConfig, stream: StreamId, label: SealLabel): Promise<CommitId> {
    const workspace = this.workspace(stream);
    if (workspace.dirty) {
      workspace.head = FakeWorld.commit(++this.commits);
      workspace.dirty = false;
      this.log.push(`commit ${stream} step ${label.step}`);
    }
    return workspace.head;
  }

  async integrate(
    _project: ProjectConfig,
    stream: StreamId,
    verified: CommitId,
  ): Promise<IntegrationOutcome> {
    const scripted = this.onIntegrate(stream);
    if (scripted) return scripted;
    const { head } = this.workspace(stream);
    if (head !== verified) return { kind: "rebased", head };
    if (this.trunk !== head) this.log.push(`merge ${stream}`);
    this.trunk = head;
    return { kind: "merged", commit: head };
  }
}

export type TestApplication = Application & { readonly store: WorkStore; readonly world: FakeWorld };

/** An application over a store and a fake world, with a repeatable clock and repeatable ids. */
export function testApplication(parts: {
  store?: WorkStore;
  world?: FakeWorld;
  policy?: Policy;
  ids?: IdSource;
  clock?: Clock;
  project?: ProjectConfig;
  ports?: AgentRuntime & Workspaces & GateRunner;
}): TestApplication {
  const world = parts.world ?? new FakeWorld();
  const ports = parts.ports ?? world;
  return {
    store: parts.store ?? new MemoryStore(),
    clock: parts.clock ?? tickingClock(),
    ids: parts.ids ?? sequentialIds(),
    policy: parts.policy ?? TEST_POLICY,
    projects: directoryOf(parts.project ?? TEST_PROJECT),
    runtime: ports,
    workspaces: ports,
    gates: ports,
    skills: { implement: "Leave your changes uncommitted." },
    isolation: IsolationSchema.parse({}),
    world,
  };
}

import {
  type Change,
  type CommitId,
  CommitIdSchema,
  type GateOutcome,
  type IntegrationOutcome,
  NO_USAGE,
  type Policy,
  type RunUsage,
  type StreamId,
} from "@boros/kernel";
import type { Inbox } from "../inbox.ts";
import type { Notice } from "../notice.ts";
import type {
  AgentRuntime,
  Application,
  Clock,
  CodeMap,
  CodeMapRequest,
  GateRequest,
  GateRunner,
  IdSource,
  Notifier,
  SealLabel,
  UnderWay,
  Work,
  WorkStore,
  WorkspaceRef,
  Workspaces,
} from "../ports.ts";
import type { ProjectConfig } from "../project.ts";
import type { RemoteChecks } from "../remote-checks.ts";
import {
  type EffectRef,
  IsolationSchema,
  type ReviewVerdict,
  type RunEnding,
  RunEndingSchema,
  type RunReport,
  type RunRequest,
} from "../run-contract.ts";
import { FakeChecks } from "./checks.ts";
import { sequentialIds, tickingClock } from "./clocks.ts";
import { APPROVED, endingOf, type FakeEnding, ONE_STEP } from "./endings.ts";
import { FakeInbox } from "./inbox.ts";
import { MemoryStore } from "./memory-store.ts";
import { directoryOf, TEST_POLICY, TEST_PROJECT } from "./projects.ts";

/**
 * `dirty` means the last run left changes that no commit holds yet. `sealed` is the ask of the last
 * seal: like the real adapter, sealing twice for the same ask commits once, whatever the workspace holds.
 */
type Workspace = { head: CommitId; dirty: boolean; sealed: number | undefined };

/**
 * A world in memory behind the ports that carry out effects. Like the real adapters, every
 * operation may be repeated and gives the same answer. Tests can script what a run, a review, a
 * gate or the trunk answers, and read what was asked in `log`, `requests` and `opened`.
 */
export class FakeWorld implements AgentRuntime, Workspaces, GateRunner, Notifier, UnderWay, CodeMap {
  readonly log: string[] = [];
  /** Every piece of work that was told to stop, and what a boros that died left under way outside. */
  readonly stopped: Work[] = [];
  left: Work[] = [];
  /** Every notice that was delivered, in order. A notice delivered twice is here twice. */
  readonly notices: Notice[] = [];
  /** What delivering a notice does besides being recorded: nothing, unless a test makes it fail. */
  onNotice: (notice: Notice) => void = () => {};
  /** Every run and every review that was started, as it was asked for. */
  readonly requests: RunRequest[] = [];
  /** Every round of gates, as it was asked for. */
  readonly rounds: GateRequest[] = [];
  /** How each workspace was opened for a run: `prepare` discards loose work, `reopen` keeps it. */
  readonly opened: string[] = [];
  /** Who each commit says did its work. */
  readonly madeBy: (string | undefined)[] = [];
  /** Every map that was asked for, as it was asked. A map that was made twice is here twice. */
  readonly maps: CodeMapRequest[] = [];
  /** The map of a project: one line that names it, unless a test says otherwise or makes it fail. */
  onMap: (request: CodeMapRequest) => string = ({ project }) => `The project ${project.id} is one module.`;
  trunk: CommitId = FakeWorld.commit(0);
  onRun: (request: RunRequest) => FakeEnding | Promise<FakeEnding> = () => ({
    kind: "succeeded",
    summary: "done",
  });
  /** What a reviewer answers, or how its run ends when it does not answer. */
  onReview: (request: RunRequest) => ReviewVerdict | Exclude<RunEnding, { kind: "answered" }> = () =>
    APPROVED;
  /** What a planner answers, or how its run ends when it does not answer. */
  onPlan: (request: RunRequest) => unknown | Exclude<RunEnding, { kind: "answered" }> = () => ONE_STEP;
  /** What a reviewer answers when a test wants an answer of another shape than a verdict. */
  onAnswer: ((request: RunRequest) => unknown) | undefined = undefined;
  /** What a stream changed. Ordinary code by default, which the usual policy does not send to review. */
  onChange: (stream: StreamId) => Change = () => ({ paths: ["src/model.ts"], lines: 10 });
  onGates: (request: GateRequest) => GateOutcome = () => ({ kind: "passed" });
  onIntegrate: (stream: StreamId) => IntegrationOutcome | undefined = () => undefined;
  /** What every run consumes. */
  usage: RunUsage = { ...NO_USAGE, inputTokens: 1_000, outputTokens: 100, costMicroUsd: 10_000, turns: 3 };
  /** Whether a run that ended is found again, as with a runtime that keeps its reports on disk. */
  remembers = true;
  private commits = 0;
  private readonly workspaces = new Map<StreamId, Workspace>();
  private readonly reports = new Map<string, RunReport>();
  /** Whether a run that is told to stop says what it consumed first, as a runtime that listens does. */
  listens = true;
  /** The runs that are under way, each with the way to end it: with a last word, or as a process that was killed. */
  private readonly inFlight = new Map<
    string,
    { say: (word: RunEnding) => void; kill: (gone: Error) => void }
  >();

  static commit(n: number): CommitId {
    return CommitIdSchema.parse(n.toString(16).padStart(40, "0"));
  }

  private workspace(stream: StreamId): Workspace {
    const existing = this.workspaces.get(stream);
    if (existing) return existing;
    const created = { head: this.trunk, dirty: false, sealed: undefined };
    this.workspaces.set(stream, created);
    return created;
  }

  /** Opens the workspace of a stream one of the three ways, and writes down which. */
  private open(how: "prepare" | "reopen" | "replant", stream: StreamId): WorkspaceRef {
    const workspace = this.workspace(stream);
    if (how === "prepare") workspace.dirty = false;
    this.opened.push(`${how} ${stream}`);
    return { stream, path: `memory://${stream}` };
  }

  prepare = async (_project: ProjectConfig, stream: StreamId) => this.open("prepare", stream);
  reopen = async (_project: ProjectConfig, stream: StreamId) => this.open("reopen", stream);
  replant = async (_project: ProjectConfig, stream: StreamId) => this.open("replant", stream);

  locate = async (_project: ProjectConfig, stream: StreamId) => ({ stream, path: `memory://${stream}` });

  async export(_project: ProjectConfig, stream: StreamId): Promise<string> {
    this.opened.push(`export ${stream}`);
    return `memory://${stream}/tree`;
  }

  /** The patch is named after how many runs worked on the stream so far, to show when it was taken. */
  async patch(_project: ProjectConfig, stream: StreamId): Promise<string> {
    const runs = this.log.filter((line) => line.startsWith(`run ${stream} `)).length;
    return `memory://${stream}/patch-after-${runs}-runs`;
  }

  resume = async (run: EffectRef) => (this.remembers ? this.reports.get(run.id) : undefined);

  /** Like the real adapters: work that was told to stop never starts. */
  private refuseIfStopped(kind: Work["kind"], ref: EffectRef): void {
    const stopped = this.stopped.some((work) => work.kind === kind && work.ref.id === ref.id);
    if (stopped) throw new Error(`The ${kind} ${ref.id} was stopped and does not start.`);
  }

  async start(request: RunRequest): Promise<RunReport> {
    this.refuseIfStopped("run", request.run);
    this.requests.push(request);
    const stopped = new Promise<RunEnding>((say, kill) => this.inFlight.set(request.run.id, { say, kill }));
    try {
      const ending = await Promise.race([this.endingOf(request), stopped]);
      const report = { ending, usage: this.usage, session: `session-of-${request.run.id}` };
      this.reports.set(request.run.id, report);
      return report;
    } finally {
      this.inFlight.delete(request.run.id);
    }
  }

  /**
   * A run that is stopped says that it was, with what it consumed, and ends. One that does not
   * listen ends without a report, as a process that was killed does.
   */
  async stop(work: Work): Promise<void> {
    this.stopped.push(work);
    this.left = this.left.filter((each) => each.kind !== work.kind || each.ref.id !== work.ref.id);
    const run = work.kind === "run" ? this.inFlight.get(work.ref.id) : undefined;
    if (this.listens) run?.say({ kind: "failed", why: "The run was stopped." });
    else run?.kill(new Error("The run ended without a report."));
  }

  async list(): Promise<Work[]> {
    const runs = [...this.requests]
      .filter((request) => this.inFlight.has(request.run.id))
      .map((request): Work => ({ kind: "run", ref: request.run }));
    return [...runs, ...this.left];
  }

  private endingOf(request: RunRequest): RunEnding | Promise<RunEnding> {
    if (request.purpose === "plan") return this.planning(request);
    return request.purpose === "review" ? this.review(request) : this.work(request);
  }

  private planning(request: RunRequest): RunEnding {
    this.log.push(`plan ${request.workspace.stream}`);
    const answered = this.onPlan(request);
    const ended = RunEndingSchema.safeParse(answered);
    return ended.success && ended.data.kind !== "answered"
      ? ended.data
      : { kind: "answered", answer: answered };
  }

  private async work(request: RunRequest): Promise<RunEnding> {
    this.log.push(`run ${request.workspace.stream} step ${request.step} attempt ${request.attempt}`);
    this.workspace(request.workspace.stream).dirty = true;
    return endingOf(await this.onRun(request));
  }

  private review(request: RunRequest): RunEnding {
    this.log.push(`review ${request.workspace.stream} round ${request.attempt}`);
    if (this.onAnswer) return { kind: "answered", answer: this.onAnswer(request) };
    const answered = this.onReview(request);
    return "verdict" in answered ? { kind: "answered", answer: answered } : answered;
  }

  async describe(request: CodeMapRequest): Promise<string> {
    this.maps.push(request);
    this.log.push(`map ${request.workspace.stream}`);
    return this.onMap(request);
  }

  async announce(_project: ProjectConfig, notice: Notice): Promise<void> {
    this.onNotice(notice);
    this.notices.push(notice);
  }

  async changes(_project: ProjectConfig, stream: StreamId, _head: CommitId): Promise<Change> {
    return this.onChange(stream);
  }

  async run(request: GateRequest): Promise<GateOutcome> {
    this.refuseIfStopped("gates", request.ref);
    this.log.push(`gates ${request.workspace.stream}`);
    this.rounds.push(request);
    return this.onGates(request);
  }

  offer = async (_project: ProjectConfig, stream: StreamId) =>
    FakeWorld.commit(this.log.push(`offer ${stream}`));

  async seal(_project: ProjectConfig, stream: StreamId, label: SealLabel): Promise<CommitId> {
    const workspace = this.workspace(stream);
    if (workspace.dirty && workspace.sealed !== label.ask) {
      workspace.head = FakeWorld.commit(++this.commits);
      workspace.dirty = false;
      workspace.sealed = label.ask;
      this.log.push(`commit ${stream} step ${label.step}`);
      this.madeBy.push(label.madeBy);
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
  ports?: AgentRuntime & Workspaces & GateRunner & CodeMap;
  inbox?: Inbox;
  checks?: RemoteChecks;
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
    underWay: world,
    notifier: world,
    codeMap: ports,
    inbox: parts.inbox ?? new FakeInbox(),
    checks: parts.checks ?? new FakeChecks(),
    skills: {
      plan: "Use as few steps as the work has.",
      implement: "Leave your changes uncommitted.",
      review: "Leave style to the linter.",
    },
    isolation: IsolationSchema.parse({}),
    world,
  };
}

export type { FakeEnding } from "./endings.ts";
export { directoryOf, TEST_POLICY, TEST_PROJECT } from "./projects.ts";

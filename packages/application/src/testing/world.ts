import {
  type Change,
  type CommitId,
  type EffectId,
  type IntegrationOutcome,
  NO_USAGE,
  type RunUsage,
  type StreamId,
} from "@boros/kernel";
import type { IsWaitGivenUp } from "../agent/closing.ts";
import type { EffectRef, ReviewVerdict, RunEnding, RunReport, RunRequest } from "../agent/run-contract.ts";
import type { SaySession } from "../agent/vendor-runtime.ts";
import { refuseUnheldGateInContainer } from "../gates/gate-request.ts";
import type { EndingOfRound, GateRunner } from "../gates/gate-runner.ts";
import type { AnswerToIntegrate, OrderToIntegrate, RoundOwed } from "../merge/way-onto-trunk.ts";
import type {
  AgentRuntime,
  CodeMap,
  CodeMapRequest,
  GateRequest,
  MarkLeft,
  SealLabel,
  UnderWay,
  Work,
  Workspaces,
} from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import { answerAsFakeAnalyst } from "./analysis.ts";
import { FakeCandidates } from "./candidates.ts";
import { APPROVED, DIAGNOSED, DONE, endingOf, endingOfAnswer, type FakeEnding, ONE_STEP } from "./endings.ts";
import { FakeKeeperOfLostRuns } from "./fake-keeper-of-lost-runs.ts";
import { type OnGate, type OnRound, RememberedGates } from "./gate-rounds.ts";
import { answerComparisonsInMemory, answerFilesChangedInMemory } from "./memory-approved-comparison.ts";
import { MemoryRepository } from "./memory-repository.ts";
import { MemoryTrunkOffers } from "./memory-trunk-offers.ts";
import { MemoryWorkspaces } from "./memory-workspaces.ts";
import { leaveOutWork, pickRunsOfStreamFromList } from "./work-listed.ts";
import { RunsInFlight, refuseStoppedWork, textWrittenByRun } from "./work-outside.ts";

/**
 * A world in memory behind the ports that carry out effects. Like the real adapters, every
 * operation may be repeated and gives the same answer. Tests can script what a run, a review, a
 * gate or the trunk answers, and read what was asked in `log`, `requests` and `opened`.
 *
 * Its workspaces are folders in memory over a repository in memory, `memory`, and pass the contract
 * that the adapter of git passes. A run writes a file of its stream there, so every run leaves work
 * to commit, and two streams clash only when a test makes them.
 */
export class FakeWorld
  extends FakeKeeperOfLostRuns
  implements AgentRuntime, Workspaces, GateRunner, UnderWay, CodeMap
{
  readonly log: string[] = [];
  /** Every piece of work that was told to stop, and what a boros that died left under way outside. */
  readonly stopped: Work[] = [];
  left: Work[] = [];
  /** Every run and every review that was started, as it was asked for. */
  readonly requests: RunRequest[] = [];
  /** Every round of gates, as it was asked for. */
  readonly rounds: GateRequest[] = [];
  /** How each workspace was opened for a run: `prepare` discards loose work, `reopen` keeps it. */
  readonly opened: string[] = [];
  /** The repository of this world and the folders of its streams: a test writes there what a run would. */
  readonly memory = new MemoryWorkspaces();
  readonly trunkOffers = new MemoryTrunkOffers(this.memory.repository);
  /** The candidates that the rounds of gates took, and where each one went. */
  readonly candidates = new FakeCandidates(this.log, this.opened, this.memory.ownChanges);
  /** Who each commit says did its work. */
  readonly madeBy: (string | undefined)[] = [];
  /** Every map that was asked for, as it was asked. A map that was made twice is here twice. */
  readonly maps: CodeMapRequest[] = [];
  /** The map of a project, made from its folder in memory, unless a test says otherwise or makes it fail. */
  onMap: (request: CodeMapRequest) => string = (request) => this.memory.mapOf(request);
  onSession: (request: RunRequest) => RunEnding | Promise<RunEnding> | undefined = () => undefined;
  onRun: (request: RunRequest) => FakeEnding | Promise<FakeEnding> = () => DONE;
  /** What a reviewer answers, or how its run ends when it does not answer. */
  onReview: (request: RunRequest) => ReviewVerdict | Exclude<RunEnding, { kind: "answered" }> = () =>
    APPROVED;
  /** What a planner answers, or how its run ends when it does not answer. */
  onPlan: (request: RunRequest) => unknown | Exclude<RunEnding, { kind: "answered" }> = () => ONE_STEP;
  /** What a proposer answers, or how its run ends when it does not answer: no proposal, unless a test says otherwise. */
  onPropose: (request: RunRequest) => unknown = () => ({ proposals: [] });
  onInterview: (request: RunRequest) => unknown = () => ({});
  /** What whoever diagnoses a step answers, or how its run ends when it does not answer. */
  onDiagnose: (request: RunRequest) => unknown | Exclude<RunEnding, { kind: "answered" }> = () => DIAGNOSED;
  /** What a planner answers when it plans again what is left of a stream: one step, unless a test says otherwise. */
  onReplan: (request: RunRequest) => unknown | Exclude<RunEnding, { kind: "answered" }> = () => ONE_STEP;
  onAnalyze: (request: RunRequest) => unknown = answerAsFakeAnalyst;
  /** What a reviewer answers when a test wants an answer of another shape than a verdict. */
  onAnswer: ((request: RunRequest) => unknown) | undefined = undefined;
  /**
   * What a stream changed, when a test says so in place of the repository. Left alone, it is what
   * its runs wrote: ordinary code, which the usual policy does not send to review.
   */
  onChange: ((stream: StreamId) => Change) | undefined = undefined;
  /** What each gate of a round does, given what its command would see: it passes, unless a test says otherwise. */
  onGate: OnGate = () => ({ kind: "passed" });
  /**
   * What a round answers: its gates in order through `onGate`, each run once for what it is asked,
   * unless a test scripts the whole round, which then answers every ask itself.
   */
  onGates: OnRound = (request, isGivenUp) => this.answered.walk(request, this.onGate, isGivenUp);
  /** What the trunk answers a stream, when a test says so in place of the repository. */
  onIntegrate: (stream: StreamId) => IntegrationOutcome | undefined = () => undefined;
  /** What shelving a workspace does first: nothing, unless a test makes it refuse, as where a git is at work. */
  onShelve: (stream: StreamId) => void = () => {};
  /** The marks of a clash that are left, when a test says so in place of the files of the workspace. */
  onMarksLeft: ((stream: StreamId) => MarkLeft[]) | undefined = undefined;
  /** What every run consumes. */
  usage: RunUsage = { ...NO_USAGE, inputTokens: 1_000, outputTokens: 100, costMicroUsd: 10_000, turns: 3 };
  /** Whether a run that ended is found again, as with a runtime that keeps its reports on disk. */
  remembers = true;
  readonly answered = new RememberedGates(this.processesLeft);
  /** Whether a run that is told to stop says what it consumed first, as a runtime that listens does. */
  listens = true;
  private readonly inFlight = new RunsInFlight();
  readonly temporaryFolders = this.inFlight.temporaryFolders;

  static readonly commit = MemoryRepository.idOf;

  /** The commit that the trunk is at. */
  get trunk(): CommitId {
    return this.memory.repository.trunk;
  }

  private openWorkspaceBy(order: "prepare" | "reopen" | "replant", stream: StreamId) {
    this.opened.push(`${order} ${stream}`);
    return this.memory[order](stream);
  }

  prepare = async (_project: ProjectConfig, stream: StreamId) => this.openWorkspaceBy("prepare", stream);
  reopen = async (_project: ProjectConfig, stream: StreamId) => this.openWorkspaceBy("reopen", stream);
  replant = async (_project: ProjectConfig, stream: StreamId) => this.openWorkspaceBy("replant", stream);
  putOnTrunk = this.memory.putOnTrunk;
  clearAndKeepReviewed = (project: ProjectConfig, stream: StreamId, reviewed: CommitId) =>
    this.prepare(project, stream).then(() => this.memory.keepReviewed(reviewed));
  locate = async (_project: ProjectConfig, stream: StreamId) => this.memory.locate(stream);
  trunkCommitUnder: Workspaces["trunkCommitUnder"] = async (_, stream, candidate) =>
    this.memory.trunkCommitUnder(stream, candidate);
  streamHead: Workspaces["streamHead"] = async (_, stream) => this.memory.headOf(stream);
  marksLeft = async (_project: ProjectConfig, stream: StreamId) =>
    this.onMarksLeft ? this.onMarksLeft(stream) : this.memory.marksLeft(stream);

  candidate = async (_project: ProjectConfig, stream: StreamId, round: EffectId) =>
    this.candidates.taking(stream, round, this.memory.candidate(stream, round));
  keptCandidate = async (_project: ProjectConfig, stream: StreamId) => this.memory.keptCandidate(stream);
  renewCandidate = async (_project: ProjectConfig, stream: StreamId, round: EffectId) =>
    this.memory.renewCandidate(stream, round);
  added = this.memory.ownChanges.added;
  pathsChangedBySeal: Workspaces["pathsChangedBySeal"] = async (_, stream, ask) =>
    this.memory.pathsChangedBySeal(stream, ask);
  stepsThatWroteLines: Workspaces["stepsThatWroteLines"] = async (_, stream, judged, lines) =>
    this.memory.stepsThatWroteLines(stream, judged, lines);
  compareWithApprovedChange = answerComparisonsInMemory(this.memory.repository);
  filesChangedSince = answerFilesChangedInMemory(this.memory.repository);
  export = async (_project: ProjectConfig, stream: StreamId, candidate: CommitId) => {
    this.candidates.copied(stream, candidate);
    return this.memory.export(stream, candidate);
  };
  onTrunk: Workspaces["onTrunk"] = async (_, _stream, candidate) => this.memory.repository.onTrunk(candidate);
  findOfferedRound = this.memory.findOfferedRound;
  hasFilesPassedByRemoteChecks = this.memory.passedFiles.hasFilesPassedByRemoteChecks;
  keepFilesPassedByRemoteChecks = this.memory.passedFiles.keepFilesPassedByRemoteChecks;
  trunkHead = async () => this.trunk;
  trunkFile: Workspaces["trunkFile"] = async (_, path, commit) => this.memory.trunkFile(path, commit);
  listFilesOfTrunk = this.memory.repository.listFilesOfTrunk;
  listMovesOldestFirst = this.memory.repository.listMovesOldestFirst;
  findCommitOnTrunk = this.memory.repository.findCommitOnTrunk;
  listPathsChangedOnTrunk = this.memory.repository.listPathsChangedOnTrunk;
  compareWithTrunk = this.memory.compareWithTrunk;
  offerTrunk: Workspaces["offerTrunk"] = async (_, trunk, round) => this.trunkOffers.offerTrunk(trunk, round);
  putOnTopOfTrunk = this.memory.wayOntoTrunk.putOnTopOfTrunk;
  putOwnCommitsOnTopOf = this.memory.wayOntoTrunk.putOwnCommitsOnTopOf;
  takeBackToOwnCommits = this.memory.wayOntoTrunk.takeBackToOwnCommits;
  moveTrunkToLastOfBatch = this.memory.wayOntoTrunk.moveTrunkToLastOfBatch;
  offer = async (_project: ProjectConfig, stream: StreamId, candidate: CommitId) => {
    this.candidates.offering(stream, candidate);
    this.memory.offer(stream, candidate);
  };
  shelve = async (_project: ProjectConfig, stream: StreamId) => {
    this.onShelve(stream);
    this.memory.shelve(stream);
  };
  discard: Workspaces["discard"] = async (_, stream) => this.memory.discard(stream);

  resume = async (run: EffectRef) => (this.remembers ? this.inFlight.findReport(run) : undefined);

  async start(request: RunRequest, _stop?: AbortSignal, saySession?: SaySession): Promise<RunReport> {
    refuseStoppedWork(this.stopped, { kind: "run", ref: request.run });
    this.requests.push(request);
    const flight = this.inFlight.begin(request.run);
    const session = this.saySessionOfStart(request, saySession);
    try {
      const ending = await Promise.race([this.endingOf(request), flight.ended]);
      const report = { ending, usage: this.usage, ...session };
      this.inFlight.keepReport(flight, report);
      return report;
    } finally {
      this.inFlight.forgetEnded(flight);
      this.processesLeft.endAfterWork({ kind: "run", ref: request.run });
    }
  }

  /**
   * A run that is stopped says that it was, with what it consumed, and ends. One that does not
   * listen ends without a report, as a process that was killed does. Either way it is no longer
   * under way once this returns, as with the real adapters, which wait for the process to end.
   */
  async stop(work: Work): Promise<void> {
    this.stopped.push(work);
    const run = this.takeFromWorkUnderWay(work);
    if (this.listens) run?.say({ kind: "failed", why: "The run was stopped." });
    else run?.kill(new Error("The run ended without a report."));
    this.processesLeft.endAfterWork(work);
  }

  async endForNow(work: Work): Promise<void> {
    this.takeFromWorkUnderWay(work)?.kill(this.processesLeft.loseStartEndedByBoros(work));
    this.processesLeft.endAfterWork(work);
  }

  private takeFromWorkUnderWay(work: Work) {
    this.left = leaveOutWork(this.left, work);
    const { inFlight, answered } = this;
    return work.kind === "run" ? inFlight.takeOut(work.ref) : answered.underWay.cutRoundShort(work.ref);
  }

  list: UnderWay["list"] = async () =>
    [this.inFlight.listRuns(), this.answered.underWay.listRounds(), this.left].flat();
  listRunsUnderWayOfStream = pickRunsOfStreamFromList;
  endProcessesLeftByEndedWork = async () => this.processesLeft.endAfterAllWorkBut(await this.list());
  processesEndedAfterWork = async (work: Work) => this.processesLeft.tellAfterWork(work);
  private endingOf(request: RunRequest): RunEnding | Promise<RunEnding> {
    return this.onSession(request) ?? this.endingByPurpose(request);
  }

  private endingByPurpose(request: RunRequest): RunEnding | Promise<RunEnding> {
    if (request.purpose === "plan") return this.planning(request);
    if (request.purpose === "propose") return this.answerWith(this.onPropose, request, request.run.id);
    if (request.purpose === "interview") return this.answerWith(this.onInterview, request, request.run.id);
    if (request.purpose === "diagnose") return this.answerWith(this.onDiagnose, request);
    if (request.purpose === "replan") return this.answerWith(this.onReplan, request);
    if (request.purpose === "analyze") return this.answerWith(this.onAnalyze, request);
    return request.purpose === "review" ? this.review(request) : this.work(request);
  }

  private planning(request: RunRequest): RunEnding {
    return this.asked(`plan ${request.workspace.stream}`, this.onPlan(request));
  }

  private async answerWith(
    answer: (request: RunRequest) => unknown,
    request: RunRequest,
    about: string = request.workspace.stream,
  ): Promise<RunEnding> {
    return this.asked(`${request.purpose} ${about}`, await answer(request));
  }

  /** What a test said of a run that only answers: the answer of the agent, or how its run ended without one. */
  private asked(logged: string, answered: unknown): RunEnding {
    this.log.push(logged);
    return endingOfAnswer(answered);
  }

  private async work(request: RunRequest): Promise<RunEnding> {
    this.log.push(`run ${request.workspace.stream} step ${request.step} attempt ${request.attempt}`);
    const { stream, path } = request.workspace;
    this.memory.write(path, `src/${stream}.ts`, textWrittenByRun(request.run));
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

  changes: Workspaces["changes"] = async (_, stream, head) =>
    this.onChange ? this.onChange(stream) : this.memory.repository.changeSince(head);

  async runRound(request: GateRequest, isGivenUp?: IsWaitGivenUp): Promise<EndingOfRound> {
    refuseUnheldGateInContainer(request);
    refuseStoppedWork(this.stopped, { kind: "gates", ref: request.ref });
    this.log.push(`gates ${request.workspace.stream}`);
    this.rounds.push(request);
    return this.answered.waitForScriptedRound(request, this.onGates(request, isGivenUp));
  }

  evidenceOfFailedGate = async (request: GateRequest) => this.answered.evidenceOfFailedGate(request);
  forgetRound = async (ref: EffectRef) => this.answered.forgetRound(ref, [this.left, this.stopped]);

  /** Like the real adapter, sealing twice for the same ask commits once, whatever the workspace holds. */
  async seal(_project: ProjectConfig, stream: StreamId, label: SealLabel): Promise<CommitId> {
    const before = this.memory.headOf(stream);
    const commit = this.memory.seal(stream, label);
    if (commit !== before) {
      this.log.push(`commit ${stream} step ${label.step}`);
      this.madeBy.push(label.madeBy);
    }
    return commit;
  }

  async integrate<Owed extends RoundOwed = never>(...order: OrderToIntegrate<Owed>): AnswerToIntegrate<Owed> {
    const [, stream, verified, roundOwed] = order;
    const [scripted, before] = [this.onIntegrate(stream), this.trunk];
    if (scripted) return scripted;
    const outcome = this.memory.integrate(stream, verified, roundOwed);
    if (this.trunk !== before) this.log.push(`merge ${stream}`);
    return outcome;
  }
}

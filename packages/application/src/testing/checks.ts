import { type CommitId, type GateOutcome, MAX_GATE_NAME_CHARS, type Place } from "@boros/kernel";
import { clipTo } from "../agent/ask-runtime.ts";
import type { IsWaitGivenUp } from "../agent/closing.ts";
import { shareDetailAmongRefusingChecks } from "../gates/refusing-checks.ts";
import {
  type FindStuckJobs,
  ForgeGaveNoAnswer,
  type HearAnsweredLook,
  type JobsOfCommit,
  type RemoteChecks,
  type ScheduleAskedAbout,
  type ScheduledCheck,
  type TrunkJudgement,
} from "../gates/remote-checks.ts";
import { tellUnnoticedChanges } from "../gates/unnoticed-changes.ts";
import type { ProjectConfig } from "../project/project.ts";
import { type RanOnSchedule, tellScheduledChecks } from "./scheduled-checks.ts";
import { type ListedJob, runStuckJobsAgain } from "./stuck-jobs-run-again.ts";

export type RanCheck =
  | { readonly kind: "ended-well"; readonly name: string }
  | { readonly kind: "refused"; readonly name: string; readonly why: string }
  | { readonly kind: "refuses-later"; readonly name: string; readonly why: string }
  | { readonly kind: "never-ends"; readonly name: string }
  | { readonly kind: "starts-late"; readonly name: string }
  | { readonly kind: "never-starts"; readonly name: string }
  | { readonly kind: "ends-well-when-run-again"; readonly name: string }
  | { readonly kind: "not-judged"; readonly name: string };

const CHECKS_UNENDED_AT_FIRST_LOOK: ReadonlySet<RanCheck["kind"]> = new Set([
  "refuses-later",
  "never-ends",
  "starts-late",
  "never-starts",
  "ends-well-when-run-again",
]);

/** The error of a commit that nothing judged, in the words that the adapter starts it with. */
function notJudged(commit: CommitId, how: string): Error {
  return new Error(`The checks at the remote did not judge the commit ${commit}: ${how}`);
}

function remoteGaveNoAnswer(commit: CommitId): Error {
  return new ForgeGaveNoAnswer(`The remote gave no answer about the checks of the commit ${commit}.`);
}

/** The name of a check as a gate: its start, with a mark, when it is longer than a gate name holds. */
function gateOf(check: RanCheck): string {
  return clipTo(check.name, MAX_GATE_NAME_CHARS);
}

function isRefusing(check: RanCheck): check is Extract<RanCheck, { readonly why: string }> {
  return check.kind === "refused" || check.kind === "refuses-later";
}

function didCheckPass({ kind }: RanCheck): boolean {
  return kind === "ended-well" || kind === "starts-late";
}

function tellWhatJobDoes({ kind }: RanCheck, wasJudged: boolean): "waits" | "runs" | "ended" {
  switch (kind) {
    case "never-starts":
    case "ends-well-when-run-again":
      return "waits";
    case "starts-late":
      return wasJudged ? "ended" : "waits";
    case "never-ends":
      return "runs";
    case "refuses-later":
      return wasJudged ? "ended" : "runs";
    case "ended-well":
    case "refused":
    case "not-judged":
      return "ended";
  }
}

export const NO_JOB_WAITS: JobsOfCommit = { kind: "no_job_waits", running: 0 };

export function tellOneJobWaitsBehindRunning(commit: CommitId): JobsOfCommit {
  return { kind: "job_waits", waiting: [{ id: `verify of ${commit}`, name: "verify" }], running: 1 };
}

function isNeverStarted({ kind }: RanCheck): boolean {
  return kind === "never-starts" || kind === "ends-well-when-run-again";
}

function nameChecksWithoutEnd(checks: readonly RanCheck[]): string[] {
  const endless = checks.filter(({ kind }) => kind === "never-ends").map(({ name }) => name);
  const unstarted = checks.filter(isNeverStarted).map(({ name }) => name);
  return [
    ...(endless.length === 0 ? [] : [`These checks never ended: ${endless.join(", ")}.`]),
    ...(unstarted.length === 0 ? [] : [`These checks had not ended: ${unstarted.join(", ")}.`]),
  ];
}

/**
 * What the port promises of checks that ended as they did. A check that never ends is refused at
 * once: the double has no clock to wait on, and waiting longer would not end it. A check that was
 * not judged fails the question at once: the double has no forge to ask for another run.
 */
export function tellOutcomeOfRanChecks(
  commit: CommitId,
  checks: readonly RanCheck[],
  asked?: ProjectConfig["checks"],
  whyNotRunAgain?: string,
): GateOutcome {
  if (checks.length === 0) throw notJudged(commit, "no check was started for it.");
  // The adapter reads the checks in the order of their names, so the one named is the first by name.
  const named = [...checks].sort((one, other) => one.name.localeCompare(other.name));
  const refusing = named.filter(isRefusing);
  const [first] = refusing;
  if (first) {
    const told = refusing.map(({ name, why }) => ({
      name,
      heading: `The check ${name} refused the work:`,
      printed: why,
    }));
    const detail = shareDetailAmongRefusingChecks(told, nameChecksWithoutEnd(named));
    const didEveryOtherCheckPass = named.every((check) => didCheckPass(check) || isRefusing(check));
    const unnoticed = tellUnnoticedChanges(asked, {
      refusing: refusing.map(({ name, why }) => ({ name, printedLists: why })),
      didEveryOtherCheckPass,
    });
    return { kind: "failed", gate: gateOf(first), detail, ...unnoticed };
  }
  const endless = named.find((check) => check.kind === "never-ends");
  if (endless) {
    const didEveryOtherCheckPass = named.every((check) => check === endless || didCheckPass(check));
    const refusing = [{ name: endless.name, printedLists: "" }];
    const unnoticed = tellUnnoticedChanges(asked, { refusing, didEveryOtherCheckPass });
    const detail = `The check ${endless.name} never ended.`;
    return { kind: "failed", gate: gateOf(endless), detail, ...unnoticed };
  }
  if (whyNotRunAgain !== undefined) throw notJudged(commit, whyNotRunAgain);
  const unstarted = named.find(isNeverStarted);
  if (unstarted) throw notJudged(commit, `the check ${unstarted.name} was never started.`);
  const dropped = named.find((check) => check.kind === "not-judged");
  if (dropped) throw notJudged(commit, `the check ${dropped.name} was ended before it judged the work.`);
  return { kind: "passed" };
}

/** Checks at a remote that exist only in memory: they say what a test tells them to, and write down what they were asked. */
export class FakeChecks implements RemoteChecks {
  /** The commits that were judged, in order. */
  readonly judged: CommitId[] = [];
  /** What the checks say of each commit they were not told the checks of. They pass unless a test says otherwise. */
  onChecks: (commit: CommitId) => GateOutcome = () => ({ kind: "passed" });
  readonly scheduled: RanOnSchedule[] = [];
  earlierRunOfTrunk: (commit: CommitId) => Place | undefined = () => undefined;
  readonly askedForJobs: CommitId[] = [];
  onJobs: (commit: CommitId) => JobsOfCommit | undefined = () => undefined;
  readonly ranAgain: string[] = [];
  private readonly runs = new Map<CommitId, readonly ListedJob[]>();
  private jobsListed = 0;
  /** How many of the next questions are to be held, and the way to let each held one go. */
  private toHold = 0;
  private readonly held: (() => void)[] = [];
  private readingsToFail = 0;
  private isPrintedTextWithheld = false;

  /** The remote ran these checks on a commit, none at all when the list is empty. */
  ran(commit: CommitId, checks: readonly RanCheck[]): void {
    this.runs.set(
      commit,
      checks.map((check) => this.listNewRun(check, 1)),
    );
  }

  private listNewRun(check: RanCheck, timesRun: number): ListedJob {
    this.jobsListed += 1;
    return { id: `job-${this.jobsListed}`, check, timesRun };
  }

  /**
   * The remote is slow about the next questions, this many: each is written down when it is asked,
   * and answered only once the test lets them go. The ones after them are answered at once.
   */
  holdNext(questions: number): void {
    this.toHold = questions;
  }

  /** Answers every question that is held, and holds none from here on. */
  letGo(): void {
    this.toHold = 0;
    for (const answer of this.held) answer();
  }

  failNextReadings(readings: number): void {
    this.readingsToFail = readings;
  }

  withholdWhatChecksPrinted(isWithheld: boolean): void {
    this.isPrintedTextWithheld = isWithheld;
  }

  async judge(
    project: ProjectConfig,
    commit: CommitId,
    isGivenUp?: IsWaitGivenUp,
    hearAnsweredLook?: HearAnsweredLook,
    findStuckJobs?: FindStuckJobs,
  ): Promise<GateOutcome> {
    const wasJudged = this.judged.includes(commit);
    this.judged.push(commit);
    const letGo = this.holdQuestionIfAsked();
    const runsOn = this.runs.get(commit)?.some(({ check }) => CHECKS_UNENDED_AT_FIRST_LOOK.has(check.kind));
    const neverAnswers = () => this.readingsToFail === Number.POSITIVE_INFINITY;
    if ((letGo || runsOn) && !neverAnswers()) await hearAnsweredLook?.();
    await letGo;
    if (neverAnswers()) throw remoteGaveNoAnswer(commit);
    this.readingsToFail = 0;
    const whyNotRunAgain =
      findStuckJobs &&
      (await runStuckJobsAgain({
        findStuckJobs,
        reruns: project.checks?.reruns ?? 0,
        isGivenUp,
        listJobs: () => this.runs.get(commit) ?? [],
        tellWhatJobsDo: (isFirstReading) => this.tellWhatJobsDo(commit, wasJudged || !isFirstReading),
        runJobAgain: (job) => this.runJobAgain(commit, job),
      }));
    const checks = this.runs.get(commit)?.map(({ check }) => check);
    const isPrintedTextNeeded = checks?.some((check) => isRefusing(check) || check.kind === "not-judged");
    if (this.isPrintedTextWithheld && isPrintedTextNeeded) throw remoteGaveNoAnswer(commit);
    const outcome =
      checks === undefined
        ? this.onChecks(commit)
        : tellOutcomeOfRanChecks(commit, checks, project.checks, whyNotRunAgain);
    await hearAnsweredLook?.();
    return outcome;
  }

  private runJobAgain(commit: CommitId, { id, check, timesRun }: ListedJob): void {
    const { name } = check;
    this.ranAgain.push(name);
    const ranNow: RanCheck = check.kind === "ends-well-when-run-again" ? { kind: "ended-well", name } : check;
    const newRun = this.listNewRun(ranNow, timesRun + 1);
    const listed = this.runs.get(commit) ?? [];
    this.runs.set(
      commit,
      listed.map((job) => (job.id === id ? newRun : job)),
    );
  }

  private holdQuestionIfAsked(): Promise<void> | undefined {
    if (this.toHold === 0) return undefined;
    this.toHold -= 1;
    return new Promise<void>((answer) => this.held.push(answer));
  }

  async listScheduledChecks(_project: ProjectConfig, asked: ScheduleAskedAbout): Promise<ScheduledCheck[]> {
    return tellScheduledChecks(this.scheduled, asked);
  }

  async judgeTrunk(
    project: ProjectConfig,
    commit: CommitId,
    isGivenUp?: IsWaitGivenUp,
    hearAnsweredLook?: HearAnsweredLook,
  ): Promise<TrunkJudgement> {
    const outcome = await this.judge(project, commit, isGivenUp, hearAnsweredLook);
    if (outcome.kind === "could_not_run") throw notJudged(commit, outcome.detail);
    const standsOn = this.earlierRunOfTrunk(commit);
    return outcome.kind === "failed" || standsOn === undefined ? outcome : { kind: "passed", standsOn };
  }

  async readJobsOfCommit(_project: ProjectConfig, commit: CommitId): Promise<JobsOfCommit> {
    this.askedForJobs.push(commit);
    if (this.readingsToFail > 0) {
      this.readingsToFail -= 1;
      throw remoteGaveNoAnswer(commit);
    }
    return this.tellWhatJobsDo(commit, this.judged.includes(commit));
  }

  private tellWhatJobsDo(commit: CommitId, wasJudged: boolean): JobsOfCommit {
    const told = this.onJobs(commit);
    if (told !== undefined) return told;
    const listed = this.runs.get(commit);
    if (listed === undefined) return NO_JOB_WAITS;
    if (listed.length === 0) return { kind: "not_listed" };
    const jobsThat = (does: "waits" | "runs") =>
      listed.filter(({ check }) => tellWhatJobDoes(check, wasJudged) === does);
    const running = jobsThat("runs").length;
    const [first, ...others] = jobsThat("waits").map(({ id, check }) => ({ id, name: gateOf(check) }));
    return first === undefined
      ? { kind: "no_job_waits", running }
      : { kind: "job_waits", waiting: [first, ...others], running };
  }
}

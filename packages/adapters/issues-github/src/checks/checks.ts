import { setTimeout as sleep } from "node:timers/promises";
import {
  type IsWaitGivenUp,
  isCheckCoveredByCertainName,
  type JobsOfCommit,
  type ProjectConfig,
  type RemoteChecks,
  type ScheduleAskedAbout,
  type ScheduledCheck,
  type TrunkJudgement,
} from "@boros/application";
import { type CommitId, type GateOutcome, MS_PER_SECOND } from "@boros/kernel";
import { CALL_TIMEOUT_MS, CREDENTIAL_TIMEOUT_MS, GITHUB_API } from "../constants.ts";
import type { Reach } from "../shared/rest.ts";
import { tokenFrom } from "../shared/token.ts";
import { answeringRunOfEachCheck, PASSING } from "./answering-runs.ts";
import type { Run } from "./check-runs.ts";
import {
  findAwaitedCheck,
  findChecksPastTheirTime,
  isPastTimeToListChecks,
  isTimeOver,
  type MomentsOfJudgement,
  noteMomentFirstFound,
} from "./check-times.ts";
import { findRunEndedForTime } from "./ended-runs.ts";
import { FailedListingsInARow } from "./failed-listings.ts";
import {
  listRunsWithoutLog,
  type RunsThatRefusedNothing,
  sortFailedRunsByLog,
  tellFirstRunThatRefusedNothing,
} from "./failed-runs.ts";
import { fetchJobsOfCommit, tellWhatJobsDo } from "./jobs-of-commit.ts";
import {
  ENDED_FOR_TIME_CONCLUSION,
  NOT_JUDGED,
  nameCheckAsGate,
  outcomeOfEndlessCheck,
  outcomeOfRefusingRuns,
} from "./refusal-outcome.ts";
import {
  nameChecksNotEndedWell,
  nameOtherUnendedChecks,
  nameUnendedChecks,
  whereOf,
} from "./refusal-words.ts";
import { askForRerunWithinReruns } from "./rerun.ts";
import { fetchScheduledChecks } from "./scheduled-checks.ts";
import { listRunsThatCount, runStuckJobAgain } from "./stuck-jobs.ts";
import { type AnsweringChecks, fetchAnsweringChecks } from "./trunk-checks.ts";

/** How often GitHub is asked whether the checks of a commit have ended. */
const POLL_MS = 15 * MS_PER_SECOND;

export type GitHubChecksOptions = {
  /** Where the API of GitHub is. A test names a server of its own. */
  readonly api?: string;
  /** The variables of the machine, of which the credential program gets two. */
  readonly machine?: Readonly<Record<string, string | undefined>>;
  /** How long GitHub may take to answer one call. */
  readonly timeoutMs?: number;
  readonly credentialTimeoutMs?: number;
  /** The clock, and the way to wait between two questions. A test brings its own. */
  readonly now?: () => number;
  readonly pause?: (ms: number) => Promise<unknown>;
};

function certainChecksFirst(runs: readonly Run[], certain: readonly string[]): Run[] {
  const isCertain = (run: Run) =>
    run.conclusion !== ENDED_FOR_TIME_CONCLUSION &&
    certain.some((name) => isCheckCoveredByCertainName(nameCheckAsGate(run), name));
  return [...runs.filter(isCertain), ...runs.filter((run) => !isCertain(run))];
}

/**
 * The error of a commit that the checks did not judge. It is no refusal of the work: the forge did
 * not do its part, so whoever asked hears that the question failed, and asks it again later.
 */
function notJudged(commit: CommitId, how: string): Error {
  return new Error(`The checks at the remote did not judge the commit ${commit}: ${how}`);
}

function findChecksNamedBy(project: ProjectConfig): NonNullable<ProjectConfig["checks"]> {
  if (project.checks === undefined)
    throw new Error(`The project ${project.id} names no checks at its remote.`);
  return project.checks;
}

type QuestionToChecks = Parameters<RemoteChecks["judge"]>;

/** One look at the checks of a commit: what it needs, and what the judgement it is part of keeps. */
type Look = MomentsOfJudgement & {
  /** How GitHub is reached this time. */
  readonly reach: Reach;
  /** What the project says of its checks. */
  readonly asked: NonNullable<ProjectConfig["checks"]>;
  readonly commit: CommitId;
  /** How long the judgement has waited. */
  readonly waitedMs: number;
  readonly trunkBranch: string | undefined;
  readonly isGivenUp: IsWaitGivenUp | undefined;
  readonly firstEveryEndedMs: Map<number, number>;
  readonly answering: AnsweringChecks;
  readonly stuckJobs: readonly string[] | undefined;
};

function branchOfTrunkAtRemote({ remote, trunk }: ProjectConfig): string {
  return remote?.branch ?? trunk;
}

export class GitHubChecks implements RemoteChecks {
  private readonly api: string;
  private readonly timeoutMs: number;
  private readonly credentialTimeoutMs: number;
  private readonly machine: Readonly<Record<string, string | undefined>>;
  private readonly now: () => number;
  private readonly pause: (ms: number) => Promise<unknown>;

  constructor({
    api = GITHUB_API,
    timeoutMs = CALL_TIMEOUT_MS,
    credentialTimeoutMs = CREDENTIAL_TIMEOUT_MS,
    machine = process.env,
    now = Date.now,
    pause = sleep,
  }: GitHubChecksOptions = {}) {
    this.api = api;
    this.timeoutMs = timeoutMs;
    this.credentialTimeoutMs = credentialTimeoutMs;
    this.machine = machine;
    this.now = now;
    this.pause = pause;
  }

  /** What a call needs. The secret is asked of the program of the project at each look, and kept nowhere. */
  private async reach(project: ProjectConfig): Promise<Reach> {
    const program = project.remote?.credentials ?? [];
    const asking = { machine: this.machine, timeoutMs: this.credentialTimeoutMs };
    return { api: this.api, token: await tokenFrom(program, asking), timeoutMs: this.timeoutMs };
  }

  private async settle(
    look: Look,
    { every, inUnendedRun, standsOn }: AnsweringChecks,
    dropped: readonly Run[],
    undecided: RunsThatRefusedNothing,
  ): Promise<TrunkJudgement | undefined> {
    const { reach, asked, commit } = look;
    const ended = await findRunEndedForTime(reach, asked.repository, dropped);
    if ("found" in ended) {
      const { found } = ended;
      const beside = [...listRunsWithoutLog(undecided), ...dropped.filter((each) => each !== found.run)];
      const closing = nameChecksNotEndedWell(beside);
      const didEveryOtherCheckPass = beside.length + undecided.blind.length === 0;
      return outcomeOfRefusingRuns([found], { asked, closing, didEveryOtherCheckPass }, found.annotation);
    }
    const failures = [...undecided.unanswered.map(({ log }) => log.silence), ...ended.failures];
    if (failures.length > 0) throw failures[0];
    if (inUnendedRun) {
      const everyEndedMs = noteMomentFirstFound(look.firstEveryEndedMs, every.length, look.nowMs);
      if (!isTimeOver(everyEndedMs, asked.startTimeoutMinutes, look.nowMs)) return undefined;
      const told = `the workflow run of the check ${inUnendedRun.name} did not end in ${asked.startTimeoutMinutes} minutes.`;
      throw notJudged(commit, `${told}${whereOf(inUnendedRun)}`);
    }
    const whyNothingRefused = tellFirstRunThatRefusedNothing(undecided);
    if (whyNothingRefused !== undefined) throw notJudged(commit, whyNothingRefused);
    const [first] = dropped;
    if (!first) return { kind: "passed", ...(standsOn === undefined ? {} : { standsOn }) };
    const ran = every.filter((run) => run.name === first.name && run.conclusion !== "skipped").length;
    const told = `the check ${first.name} ended as ${first.conclusion}. Times it was run: ${ran}.${whereOf(first)}`;
    const whyNotRunAgain = await askForRerunWithinReruns(look, { job: first.id, timesRun: ran, told });
    if (whyNotRunAgain !== undefined) throw notJudged(commit, whyNotRunAgain);
    return undefined;
  }

  private async look(look: Look): Promise<TrunkJudgement | undefined> {
    const { reach, commit, answering } = look;
    const { repository, timeoutMinutes, startTimeoutMinutes } = look.asked;
    const counting = listRunsThatCount(look);
    const runs = answeringRunOfEachCheck(counting);
    const unended = runs.filter((run) => run.status !== "completed" || look.rerunAskedMs.has(run.id));
    const awaited = unended.map((run) => findAwaitedCheck(look, counting, run));
    const { endless, neverStarted } = findChecksPastTheirTime(awaited, look.asked, look.nowMs);
    const isInTime = unended.length > 0 && endless.length === 0 && neverStarted.length === 0;
    const whyNotRunAgain = isInTime ? await runStuckJobAgain(look) : undefined;
    if (isInTime && whyNotRunAgain === undefined) return undefined;
    const unpassed = runs.filter((run) => run.status === "completed" && !PASSING.has(run.conclusion ?? ""));
    const dropped = unpassed.filter((run) => NOT_JUDGED.has(run.conclusion ?? ""));
    const failed = certainChecksFirst(
      unpassed.filter((run) => !dropped.includes(run)),
      look.asked.certain,
    );
    const { refusing, ...undecided } = await sortFailedRunsByLog(reach, repository, failed);
    const withoutLog = listRunsWithoutLog(undecided);
    const [first, ...others] = refusing;
    const notEndedWell = [...undecided.blind, ...withoutLog, ...dropped];
    if (first) {
      const closing = [
        ...nameChecksNotEndedWell(notEndedWell),
        ...nameUnendedChecks(endless, timeoutMinutes),
        ...nameOtherUnendedChecks(unended.filter((run) => !endless.includes(run))),
      ];
      const didEveryOtherCheckPass = notEndedWell.length + unended.length === 0;
      return outcomeOfRefusingRuns([first, ...others], {
        asked: look.asked,
        closing,
        didEveryOtherCheckPass,
      });
    }
    // Nothing judged a commit that no check was started for, however little time the project gives.
    if (runs.length === 0 && isPastTimeToListChecks(look.waitedMs, look.asked)) {
      throw notJudged(commit, "no check was started for it.");
    }
    const [slow] = endless;
    if (slow) {
      const closing = nameChecksNotEndedWell(withoutLog);
      const didEveryOtherCheckPass = notEndedWell.length + unended.length === 1;
      return outcomeOfEndlessCheck(slow, { asked: look.asked, closing, didEveryOtherCheckPass });
    }
    const [unstarted] = neverStarted;
    const whyNotStarted = unstarted
      ? `the check ${unstarted.name} was not started in ${startTimeoutMinutes} minutes.${whereOf(unstarted)}`
      : whyNotRunAgain;
    if (whyNotStarted !== undefined)
      throw undecided.unanswered[0]?.log.silence ?? notJudged(commit, whyNotStarted);
    if (runs.length === 0) return undefined;
    return this.settle(look, answering, dropped, undecided);
  }

  judge(...asked: QuestionToChecks): Promise<GateOutcome> {
    return this.judgeChecksOf(undefined, asked);
  }

  judgeTrunk(...asked: Parameters<RemoteChecks["judgeTrunk"]>): Promise<TrunkJudgement> {
    return this.judgeChecksOf(branchOfTrunkAtRemote(asked[0]), asked);
  }

  async listScheduledChecks(project: ProjectConfig, asked: ScheduleAskedAbout): Promise<ScheduledCheck[]> {
    const { repository } = findChecksNamedBy(project);
    return fetchScheduledChecks(await this.reach(project), {
      ...asked,
      repository,
      branch: branchOfTrunkAtRemote(project),
    });
  }

  async readJobsOfCommit(project: ProjectConfig, commit: CommitId): Promise<JobsOfCommit> {
    const { repository } = findChecksNamedBy(project);
    return fetchJobsOfCommit(await this.reach(project), repository, commit);
  }

  private async judgeChecksOf(
    trunkBranch: string | undefined,
    [project, commit, isGivenUp, hearAnsweredLook, findStuckJobs]: QuestionToChecks,
  ): Promise<TrunkJudgement> {
    const asked = findChecksNamedBy(project);
    const started = this.now();
    const kept = {
      trunkBranch,
      isGivenUp,
      rerunAskedMs: new Map<number, number>(),
      firstInProgressMs: new Map<number, number>(),
      firstNotStartedMs: new Map<number, number>(),
      firstEveryEndedMs: new Map<number, number>(),
    };
    const failedListings = new FailedListingsInARow();
    for (;;) {
      const look = await failedListings.readListingUnlessUnanswered(async () => {
        const reach = await this.reach(project);
        const nowMs = this.now();
        const asking = { reach, asked, commit, ...kept, nowMs, waitedMs: nowMs - started };
        return { ...asking, answering: await fetchAnsweringChecks(asking) };
      });
      const stuckJobs = look && (await findStuckJobs?.(tellWhatJobsDo(look.answering.every)));
      const outcome = look && (await this.look({ ...look, stuckJobs }));
      if (look) await hearAnsweredLook?.();
      if (outcome) return outcome;
      await this.pause(POLL_MS);
    }
  }
}

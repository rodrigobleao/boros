import { setTimeout as sleep } from "node:timers/promises";
import {
  clipTo,
  type IsWaitGivenUp,
  isCheckCoveredByCertainName,
  type ProjectConfig,
  type RemoteChecks,
  shareDetailAmongRefusingChecks,
  type TrunkJudgement,
} from "@boros/application";
import { type CommitId, type GateOutcome, MAX_GATE_NAME_CHARS, MS_PER_SECOND } from "@boros/kernel";
import { CALL_TIMEOUT_MS, CREDENTIAL_TIMEOUT_MS, GITHUB_API } from "../constants.ts";
import type { Reach } from "../shared/rest.ts";
import { tokenFrom } from "../shared/token.ts";
import { fetchAnnotationNamingTimeLimit } from "./annotations.ts";
import { fetchEveryRunOfCommit, type Run } from "./check-runs.ts";
import {
  findAwaitedCheck,
  findChecksPastTheirTime,
  isPastTimeToListChecks,
  isTimeOver,
  type MomentsOfJudgement,
  noteMomentFirstFound,
} from "./check-times.ts";
import {
  type RunsThatRefusedNothing,
  sortFailedRunsByLog,
  tellFirstRunThatRefusedNothing,
} from "./failed-runs.ts";
import { hasLogOfTimeLimit, type LogOfCheck } from "./log-tail.ts";
import { fetchLogOfActionsJob } from "./logs.ts";
import {
  nameChecksNotEndedWell,
  nameOtherUnendedChecks,
  nameUnendedChecks,
  type RunWithLog,
  tellRefusingRun,
  whereOf,
} from "./refusal-words.ts";
import { askForRerunUnlessGivenUp } from "./rerun.ts";
import { type AnsweringChecks, answeringChecksOfTrunk, fetchSuitesOfBranch } from "./trunk-checks.ts";

/** How often GitHub is asked whether the checks of a commit have ended. */
const POLL_MS = 15 * MS_PER_SECOND;

/** The ways a check ends that do not refuse the work. */
const PASSING: ReadonlySet<string | null> = new Set(["success", "neutral", "skipped"]);

const CANCELLED_CONCLUSION = "cancelled";

/**
 * The ways a check ends that say nothing of the work: the forge ended it, or never ran it. The
 * work is not refused for them: the forge is asked to run the check again.
 */
const NOT_JUDGED: ReadonlySet<string | null> = new Set([CANCELLED_CONCLUSION, "startup_failure", "stale"]);

const ENDED_FOR_TIME_CONCLUSION = "timed_out";

const SKIPPED_RUN_WEIGHT = 0;
const ENDED_RUN_WEIGHT = 1;
const UNFINISHED_RUN_WEIGHT = 2;
const REFUSING_RUN_WEIGHT = 3;

export type GitHubChecksOptions = {
  /** Where the API of GitHub is. A test names a server of its own. */
  readonly api?: string;
  /** The variables of the machine, of which the credential program gets two. */
  readonly machine?: Readonly<Record<string, string | undefined>>;
  /** How long GitHub may take to answer one call. */
  readonly timeoutMs?: number;
  /** The clock, and the way to wait between two questions. A test brings its own. */
  readonly now?: () => number;
  readonly pause?: (ms: number) => Promise<unknown>;
};

function weightOfRun(run: Run): number {
  if (run.status !== "completed") return UNFINISHED_RUN_WEIGHT;
  if (run.conclusion === "skipped") return SKIPPED_RUN_WEIGHT;
  return PASSING.has(run.conclusion) || NOT_JUDGED.has(run.conclusion)
    ? ENDED_RUN_WEIGHT
    : REFUSING_RUN_WEIGHT;
}

function answeringRunOfEachCheck(runs: readonly Run[]): Run[] {
  const byName = new Map<string, Run>();
  // GitHub numbers the runs as it makes them, so the one that comes last by number is the newest.
  for (const run of [...runs].sort((one, other) => one.id - other.id)) {
    const kept = byName.get(run.name);
    if (!kept || weightOfRun(run) >= weightOfRun(kept)) byName.set(run.name, run);
  }
  return [...byName.values()].sort((one, other) => one.name.localeCompare(other.name));
}

/**
 * The name that a check has as a gate: its own when a gate name holds it, and otherwise its start,
 * with a mark where it was cut. A job of a matrix has a name longer than that, and a name that the
 * log of a stream does not hold could never be read again. The detail says the name whole.
 */
function gateOf(run: Run): string {
  return clipTo(run.name, MAX_GATE_NAME_CHARS);
}

function certainChecksFirst(runs: readonly Run[], certain: readonly string[]): Run[] {
  const isCertain = (run: Run) =>
    run.conclusion !== ENDED_FOR_TIME_CONCLUSION &&
    certain.some((name) => isCheckCoveredByCertainName(gateOf(run), name));
  return [...runs.filter(isCertain), ...runs.filter((run) => !isCertain(run))];
}

function isRunEndedForTime(run: Run, log: LogOfCheck, limitAnnotation?: string): boolean {
  if (run.conclusion === ENDED_FOR_TIME_CONCLUSION) return true;
  return NOT_JUDGED.has(run.conclusion) && (hasLogOfTimeLimit(log) || limitAnnotation !== undefined);
}

function outcomeOfRefusingRuns(
  first: RunWithLog,
  others: readonly RunWithLog[],
  closing: readonly string[],
  limitAnnotation?: string,
): Extract<GateOutcome, { kind: "failed" }> {
  const annotated = limitAnnotation === undefined ? [] : [`GitHub says of it: ${limitAnnotation}`];
  const told = [first, ...others].map(tellRefusingRun);
  return {
    kind: "failed",
    gate: gateOf(first.run),
    detail: shareDetailAmongRefusingChecks(told, [...annotated, ...closing]),
    ...(isRunEndedForTime(first.run, first.log, limitAnnotation) ? { certain: false } : {}),
  };
}

/**
 * The error of a commit that the checks did not judge. It is no refusal of the work: the forge did
 * not do its part, so whoever asked hears that the question failed, and asks it again later.
 */
function notJudged(commit: CommitId, how: string): Error {
  return new Error(`The checks at the remote did not judge the commit ${commit}: ${how}`);
}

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
};

async function fetchAnsweringChecks(look: Look): Promise<AnsweringChecks> {
  const { reach, asked, commit, waitedMs, trunkBranch } = look;
  if (trunkBranch === undefined)
    return { every: await fetchEveryRunOfCommit(reach, asked.repository, commit) };
  // why: the last checks of a run that ends between the two calls would be missed; held by "is refused by a check that was listed while boros asked whether the run had ended"
  const suites = await fetchSuitesOfBranch(reach, asked.repository, commit, trunkBranch);
  const listed = await fetchEveryRunOfCommit(reach, asked.repository, commit);
  const ofTrunk = answeringChecksOfTrunk(listed, suites, asked.repository);
  return ofTrunk ?? { every: isPastTimeToListChecks(waitedMs, asked) ? listed : [] };
}

export class GitHubChecks implements RemoteChecks {
  private readonly api: string;
  private readonly timeoutMs: number;
  private readonly machine: Readonly<Record<string, string | undefined>>;
  private readonly now: () => number;
  private readonly pause: (ms: number) => Promise<unknown>;

  constructor({
    api = GITHUB_API,
    timeoutMs = CALL_TIMEOUT_MS,
    machine = process.env,
    now = Date.now,
    pause = sleep,
  }: GitHubChecksOptions = {}) {
    this.api = api;
    this.timeoutMs = timeoutMs;
    this.machine = machine;
    this.now = now;
    this.pause = pause;
  }

  /** What a call needs. The secret is asked of the program of the project at each look, and kept nowhere. */
  private async reach(project: ProjectConfig): Promise<Reach> {
    const program = project.remote?.credentials ?? [];
    // unobservable: duration: a test would wait ten seconds for a program that says nothing
    const asking = { machine: this.machine, timeoutMs: CREDENTIAL_TIMEOUT_MS };
    return { api: this.api, token: await tokenFrom(program, asking), timeoutMs: this.timeoutMs };
  }

  /**
   * What is said once every check of a commit ended and none refused the work for sure. They
   * passed, unless GitHub ended some of them. One of those that ran out of time refused the work
   * after all. Otherwise GitHub is asked to run the first of them again, and the wait goes on: one
   * at a time, since GitHub runs no job again while it runs another of the same workflow again.
   * How many times a check was run is counted at GitHub and kept nowhere, so a boros that died and
   * asks again counts the same. With no run left, or a GitHub that will not run it, nothing judged
   * the commit. Nor did it when a check ran and said it could tell nothing: running it again would
   * tell nothing more, so nothing is run again.
   */
  private async settle(
    look: Look,
    { every, inUnendedRun, standsOn }: AnsweringChecks,
    dropped: readonly Run[],
    undecided: RunsThatRefusedNothing,
  ): Promise<TrunkJudgement | undefined> {
    const { reach, asked, commit } = look;
    for (const run of dropped) {
      const log = await fetchLogOfActionsJob(reach, asked.repository, run.id);
      const isUnexplained = run.conclusion === CANCELLED_CONCLUSION && !hasLogOfTimeLimit(log);
      const annotation = isUnexplained
        ? await fetchAnnotationNamingTimeLimit(reach, asked.repository, run.id)
        : undefined;
      const beside = [...undecided.unread.map((each) => each.run), ...dropped.filter((each) => each !== run)];
      if (isRunEndedForTime(run, log, annotation))
        return outcomeOfRefusingRuns({ run, log }, [], nameChecksNotEndedWell(beside), annotation);
    }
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
    if (ran > asked.reruns) throw notJudged(commit, told);
    const { refusedAs } = await askForRerunUnlessGivenUp(look, first.id);
    if (refusedAs !== undefined) throw notJudged(commit, `${told} It was not run again: ${refusedAs}`);
    look.rerunAskedMs.set(first.id, look.nowMs);
    return undefined;
  }

  private async look(look: Look): Promise<TrunkJudgement | undefined> {
    const { reach, commit } = look;
    const { repository, timeoutMinutes, startTimeoutMinutes } = look.asked;
    const answering = await fetchAnsweringChecks(look);
    const runs = answeringRunOfEachCheck(answering.every);
    const unended = runs.filter((run) => run.status !== "completed" || look.rerunAskedMs.has(run.id));
    const awaited = unended.map((run) => findAwaitedCheck(look, answering.every, run));
    const { endless, neverStarted } = findChecksPastTheirTime(awaited, look.asked, look.nowMs);
    if (unended.length > 0 && endless.length === 0 && neverStarted.length === 0) return undefined;
    const unpassed = runs.filter((run) => run.status === "completed" && !PASSING.has(run.conclusion ?? ""));
    const dropped = unpassed.filter((run) => NOT_JUDGED.has(run.conclusion ?? ""));
    const failed = certainChecksFirst(
      unpassed.filter((run) => !dropped.includes(run)),
      look.asked.certain,
    );
    const { refusing, blind, unread } = await sortFailedRunsByLog(reach, repository, failed);
    const unreadRuns = unread.map(({ run }) => run);
    const [first, ...others] = refusing;
    if (first) {
      const notEndedWell = nameChecksNotEndedWell([...blind, ...unreadRuns, ...dropped]);
      return outcomeOfRefusingRuns(first, others, [
        ...notEndedWell,
        ...nameUnendedChecks(endless, timeoutMinutes),
        ...nameOtherUnendedChecks(unended.filter((run) => !endless.includes(run))),
      ]);
    }
    // Nothing judged a commit that no check was started for, however little time the project gives.
    if (runs.length === 0 && isPastTimeToListChecks(look.waitedMs, look.asked)) {
      throw notJudged(commit, "no check was started for it.");
    }
    const [slow] = endless;
    if (slow) {
      const told = `The check ${slow.name} at the remote did not end in ${timeoutMinutes} minutes.`;
      const detail = [told, ...nameChecksNotEndedWell(unreadRuns)].join("\n");
      return { kind: "failed", gate: gateOf(slow), detail };
    }
    const [unstarted] = neverStarted;
    if (unstarted) {
      const told = `the check ${unstarted.name} was not started in ${startTimeoutMinutes} minutes.`;
      throw notJudged(commit, `${told}${whereOf(unstarted)}`);
    }
    if (runs.length === 0) return undefined;
    return this.settle(look, answering, dropped, { blind, unread });
  }

  judge(project: ProjectConfig, commit: CommitId, isGivenUp?: IsWaitGivenUp): Promise<GateOutcome> {
    return this.judgeChecksOf(project, commit, { trunkBranch: undefined, isGivenUp });
  }

  judgeTrunk(project: ProjectConfig, commit: CommitId, isGivenUp?: IsWaitGivenUp): Promise<TrunkJudgement> {
    return this.judgeChecksOf(project, commit, {
      trunkBranch: project.remote?.branch ?? project.trunk,
      isGivenUp,
    });
  }

  private async judgeChecksOf(
    project: ProjectConfig,
    commit: CommitId,
    question: Pick<Look, "trunkBranch" | "isGivenUp">,
  ): Promise<TrunkJudgement> {
    const asked = project.checks;
    if (asked === undefined) throw new Error(`The project ${project.id} names no checks at its remote.`);
    const started = this.now();
    const kept = {
      rerunAskedMs: new Map<number, number>(),
      firstInProgressMs: new Map<number, number>(),
      firstNotStartedMs: new Map<number, number>(),
      firstEveryEndedMs: new Map<number, number>(),
    };
    for (;;) {
      const reach = await this.reach(project);
      const nowMs = this.now();
      const waitedMs = nowMs - started;
      const outcome = await this.look({ reach, asked, commit, ...kept, ...question, nowMs, waitedMs });
      if (outcome) return outcome;
      await this.pause(POLL_MS);
    }
  }
}

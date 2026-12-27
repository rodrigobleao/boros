import { setTimeout as sleep } from "node:timers/promises";
import {
  clipTo,
  isCheckCoveredByCertainName,
  type ProjectConfig,
  REMOTE_REFUSAL_WORDS,
  type RemoteChecks,
  type TrunkJudgement,
} from "@boros/application";
import {
  type CommitId,
  type GateOutcome,
  MAX_GATE_NAME_CHARS,
  MS_PER_MINUTE,
  MS_PER_SECOND,
} from "@boros/kernel";
import { fetchAnnotationNamingTimeLimit } from "./annotations.ts";
import { fetchEveryRunOfCommit, type Run } from "./check-runs.ts";
import { CALL_TIMEOUT_MS, CREDENTIAL_TIMEOUT_MS, GITHUB_API } from "./constants.ts";
import type { LogReading } from "./log-tail.ts";
import { fetchLogOfActionsJob } from "./logs.ts";
import { attempt, type Reach } from "./rest.ts";
import { tokenFrom } from "./token.ts";
import { type AnsweringChecks, answeringChecksOfTrunk, fetchSuitesOfBranch } from "./trunk-checks.ts";

/** How often GitHub is asked whether the checks of a commit have ended. */
const POLL_MS = 15 * MS_PER_SECOND;

/** A forge starts the checks of a commit within seconds. Past this, no workflow is going to start one. */
const START_GRACE_MS = 3 * MS_PER_MINUTE;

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

/** Where a check is seen, after a space, when GitHub says where. */
function whereOf(run: Run): string {
  return run.html_url ? ` ${run.html_url}` : "";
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

function isRunEndedForTime(run: Run, log: LogReading, limitAnnotation?: string): boolean {
  if (run.conclusion === ENDED_FOR_TIME_CONCLUSION) return true;
  return NOT_JUDGED.has(run.conclusion) && (log.ranOutOfTime || limitAnnotation !== undefined);
}

/**
 * The refusal of a check, with the end of what it printed up to its failure. The others are named
 * last, where the end of a long detail is kept, so that whoever mends the work knows of them before
 * the next round: the ones that refused it too, then the ones that the forge ended, of which
 * nobody asked whether they judged it.
 */
function outcomeOfRefusedCheck(
  run: Run,
  log: LogReading,
  others: readonly Run[],
  dropped: readonly Run[],
  limitAnnotation?: string,
): Extract<GateOutcome, { kind: "failed" }> {
  const { tail } = log;
  const said = tail === "" ? "" : `\n${REMOTE_REFUSAL_WORDS.lineBeforeOutput}\n${tail}`;
  const annotated =
    limitAnnotation === undefined ? "" : `\n${REMOTE_REFUSAL_WORDS.beforeAnnotation}${limitAnnotation}`;
  const too = others.map((other) => other.name).join(", ");
  const also = too === "" ? "" : `\n${REMOTE_REFUSAL_WORDS.beforeOthersThatRefused}${too}.`;
  const rest = dropped.map((other) => `${other.name} (${other.conclusion})`).join(", ");
  const beside = rest === "" ? "" : `\n${REMOTE_REFUSAL_WORDS.beforeOthersThatEndedBadly}${rest}.`;
  const { beforeCheckName, beforeConclusion } = REMOTE_REFUSAL_WORDS;
  const heading = `${beforeCheckName}${run.name}${beforeConclusion}${run.conclusion}.${whereOf(run)}`;
  return {
    kind: "failed",
    gate: gateOf(run),
    detail: `${heading}${said}${annotated}${also}${beside}`,
    ...(isRunEndedForTime(run, log, limitAnnotation) ? { certain: false } : {}),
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
type Look = {
  /** How GitHub is reached this time. */
  readonly reach: Reach;
  /** What the project says of its checks. */
  readonly asked: NonNullable<ProjectConfig["checks"]>;
  readonly commit: CommitId;
  /** The runs that the judgement had run again. Each is waited for until GitHub lists the run that follows it. */
  readonly rerun: Set<number>;
  /** How long the judgement has waited. */
  readonly waitedMs: number;
  readonly trunkBranch: string | undefined;
};

function timeOfProjectMs(look: Look): number {
  return look.asked.timeoutMinutes * MS_PER_MINUTE;
}

function isPastTimeToStart(look: Look): boolean {
  return look.waitedMs >= Math.min(START_GRACE_MS, timeOfProjectMs(look));
}

async function fetchAnsweringChecks(look: Look): Promise<AnsweringChecks> {
  const { reach, asked, commit, trunkBranch } = look;
  if (trunkBranch === undefined)
    return { every: await fetchEveryRunOfCommit(reach, asked.repository, commit) };
  // why: the last checks of a run that ends between the two calls would be missed; held by "is refused by a check that was listed while boros asked whether the run had ended"
  const suites = await fetchSuitesOfBranch(reach, asked.repository, commit, trunkBranch);
  const listed = await fetchEveryRunOfCommit(reach, asked.repository, commit);
  const ofTrunk = answeringChecksOfTrunk(listed, suites, asked.repository);
  return ofTrunk ?? { every: isPastTimeToStart(look) ? listed : [] };
}

/**
 * The checks that GitHub runs on a commit, as one more gate of a project: the workflows of the
 * repository judge the work, on the machines of GitHub. boros waits, asks now and then, and reports
 * the first check that refused the work with the end of what it printed. A check that GitHub ended
 * without judging the work refuses nothing: GitHub is asked to run it again, and when it will not,
 * the judgement fails and blames nobody. Neither does a check that ran and said, in a line of its
 * log, that it could tell nothing about the change: the judgement fails, and nothing is run again.
 */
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
    blind: readonly Run[],
  ): Promise<TrunkJudgement | undefined> {
    const { reach, asked, commit } = look;
    for (const run of dropped) {
      const log = await fetchLogOfActionsJob(reach, asked.repository, run.id);
      const isUnexplained = run.conclusion === CANCELLED_CONCLUSION && !log.ranOutOfTime;
      const annotation = isUnexplained
        ? await fetchAnnotationNamingTimeLimit(reach, asked.repository, run.id)
        : undefined;
      const beside = dropped.filter((each) => each !== run);
      if (isRunEndedForTime(run, log, annotation))
        return outcomeOfRefusedCheck(run, log, [], beside, annotation);
    }
    if (inUnendedRun) {
      if (look.waitedMs < timeOfProjectMs(look)) return undefined;
      const told = `the workflow run of the check ${inUnendedRun.name} did not end in ${asked.timeoutMinutes} minutes.`;
      throw notJudged(commit, `${told}${whereOf(inUnendedRun)}`);
    }
    const [unsure] = blind;
    if (unsure) {
      throw notJudged(
        commit,
        `the check ${unsure.name} ran and could tell nothing about the change.${whereOf(unsure)}`,
      );
    }
    const [first] = dropped;
    if (!first) return { kind: "passed", ...(standsOn === undefined ? {} : { standsOn }) };
    const ran = every.filter((run) => run.name === first.name && run.conclusion !== "skipped").length;
    const told = `the check ${first.name} ended as ${first.conclusion}. Times it was run: ${ran}.${whereOf(first)}`;
    if (ran > asked.reruns) throw notJudged(commit, told);
    // For GitHub Actions the check run is the job, under one number.
    const again = await attempt(reach, "POST", `/repos/${asked.repository}/actions/jobs/${first.id}/rerun`);
    if (again.kind === "refused")
      throw notJudged(commit, `${told} It was not run again: ${again.failure.message}`);
    look.rerun.add(first.id);
    return undefined;
  }

  /**
   * One look at the checks of a commit. Answers how they ended, or nothing while there is something
   * to wait for. A check that refused the work ends the wait at once, whatever the others do.
   */
  private async look(look: Look): Promise<TrunkJudgement | undefined> {
    const { reach, commit, waitedMs } = look;
    const { repository, timeoutMinutes } = look.asked;
    const answering = await fetchAnsweringChecks(look);
    const runs = answeringRunOfEachCheck(answering.every);
    const unpassed = runs.filter((run) => run.status === "completed" && !PASSING.has(run.conclusion ?? ""));
    const dropped = unpassed.filter((run) => NOT_JUDGED.has(run.conclusion ?? ""));
    const failed = certainChecksFirst(
      unpassed.filter((run) => !dropped.includes(run)),
      look.asked.certain,
    );
    // A check that failed and said it could tell nothing refuses nothing: the next one may.
    const blind: Run[] = [];
    for (const [index, refused] of failed.entries()) {
      const log = await fetchLogOfActionsJob(reach, repository, refused.id);
      if (!log.couldTellNothing)
        return outcomeOfRefusedCheck(refused, log, failed.slice(index + 1), [...blind, ...dropped]);
      blind.push(refused);
    }
    // Nothing judged a commit that no check was started for, however little time the project gives.
    if (runs.length === 0 && isPastTimeToStart(look)) {
      throw notJudged(commit, "no check was started for it.");
    }
    const slow = runs.find((run) => run.status !== "completed" || look.rerun.has(run.id));
    if (slow && waitedMs >= timeOfProjectMs(look)) {
      const detail = `The check ${slow.name} at the remote did not end in ${timeoutMinutes} minutes.`;
      return { kind: "failed", gate: gateOf(slow), detail };
    }
    if (slow || runs.length === 0) return undefined;
    return this.settle(look, answering, dropped, blind);
  }

  judge(project: ProjectConfig, commit: CommitId): Promise<GateOutcome> {
    return this.judgeChecksOf(project, commit);
  }

  judgeTrunk(project: ProjectConfig, commit: CommitId): Promise<TrunkJudgement> {
    return this.judgeChecksOf(project, commit, project.remote?.branch ?? project.trunk);
  }

  private async judgeChecksOf(
    project: ProjectConfig,
    commit: CommitId,
    trunkBranch?: string,
  ): Promise<TrunkJudgement> {
    const asked = project.checks;
    if (asked === undefined) throw new Error(`The project ${project.id} names no checks at its remote.`);
    const started = this.now();
    const rerun = new Set<number>();
    for (;;) {
      const reach = await this.reach(project);
      const waitedMs = this.now() - started;
      const outcome = await this.look({ reach, asked, commit, rerun, waitedMs, trunkBranch });
      if (outcome) return outcome;
      await this.pause(POLL_MS);
    }
  }
}

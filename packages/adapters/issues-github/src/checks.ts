import { setTimeout as sleep } from "node:timers/promises";
import type { CommitStanding, ProjectConfig, RemoteChecks } from "@boros/application";
import { type CommitId, type GateOutcome, MS_PER_MINUTE, MS_PER_SECOND } from "@boros/kernel";
import {
  findFirstRefusingRun,
  gateNameOfRun,
  parseCheckRuns,
  pathOfCheckRuns,
  type RefusingRun,
  type Run,
  sortAnsweringRuns,
} from "./check-runs.ts";
import { CALL_TIMEOUT_MS, CREDENTIAL_TIMEOUT_MS, GITHUB_API } from "./constants.ts";
import { attempt, call, type Reach } from "./rest.ts";
import { standingOfCheckRuns } from "./standing.ts";
import { tokenFrom } from "./token.ts";

/** How often GitHub is asked whether the checks of a commit have ended. */
const POLL_MS = 15 * MS_PER_SECOND;

/** A forge starts the checks of a commit within seconds. Past this, no workflow is going to start one. */
const START_GRACE_MS = 3 * MS_PER_MINUTE;

const STATUSES_OF_UNKNOWN_COMMIT: ReadonlySet<number> = new Set([404, 422]);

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

/** Where a check is seen, after a space, when GitHub says where. */
function whereOf(run: Run): string {
  return run.html_url ? ` ${run.html_url}` : "";
}

/**
 * The refusal of a check, with the end of what it printed up to its failure. The others are named
 * last, where the end of a long detail is kept, so that whoever mends the work knows of them before
 * the next round: the ones that refused it too, then the ones that the forge ended, of which
 * nobody asked whether they judged it.
 */
function outcomeOfRefusedCheck(
  { run, log: { tail } }: RefusingRun,
  others: readonly Run[],
  dropped: readonly Run[],
): GateOutcome {
  const said = tail === "" ? "" : `\nThe end of what it printed:\n${tail}`;
  const too = others.map((other) => other.name).join(", ");
  const also = too === "" ? "" : `\nThese checks refused the work too: ${too}.`;
  const rest = dropped.map((other) => `${other.name} (${other.conclusion})`).join(", ");
  const beside = rest === "" ? "" : `\nThese checks did not end well either: ${rest}.`;
  return {
    kind: "failed",
    gate: gateNameOfRun(run),
    detail: `The check ${run.name} at the remote ended as ${run.conclusion}.${whereOf(run)}${said}${also}${beside}`,
  };
}

/**
 * The error of a commit that the checks did not judge. It is no refusal of the work: the forge did
 * not do its part, so whoever asked hears that the question failed, and asks it again later.
 */
function notJudged(commit: CommitId, how: string): Error {
  return new Error(`The checks at the remote did not judge the commit ${commit}: ${how}`);
}

type ChecksNamed = NonNullable<ProjectConfig["checks"]>;

function checksNamedBy(project: ProjectConfig): ChecksNamed {
  if (project.checks === undefined)
    throw new Error(`The project ${project.id} names no checks at its remote.`);
  return project.checks;
}

/** One look at the checks of a commit: what it needs, and what the judgement it is part of keeps. */
type Look = {
  /** How GitHub is reached this time. */
  readonly reach: Reach;
  /** What the project says of its checks. */
  readonly asked: ChecksNamed;
  readonly commit: CommitId;
  /** The runs that the judgement had run again. Each is waited for until GitHub lists the run that follows it. */
  readonly rerun: Set<number>;
  /** How long the judgement has waited. */
  readonly waitedMs: number;
};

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
    every: readonly Run[],
    dropped: readonly Run[],
    blind: readonly Run[],
  ): Promise<GateOutcome | undefined> {
    const { reach, asked, commit } = look;
    const refusal = await findFirstRefusingRun({ reach, repository: asked.repository }, dropped);
    if (refusal) {
      const beside = dropped.filter((each) => each !== refusal.run);
      return outcomeOfRefusedCheck(refusal, [], beside);
    }
    const [unsure] = blind;
    if (unsure) {
      throw notJudged(
        commit,
        `the check ${unsure.name} ran and could tell nothing about the change.${whereOf(unsure)}`,
      );
    }
    const [first] = dropped;
    if (!first) return { kind: "passed" };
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
  private async look(look: Look): Promise<GateOutcome | undefined> {
    const { reach, commit, waitedMs } = look;
    const { repository, timeoutMinutes } = look.asked;
    const every = parseCheckRuns(await call(reach, "GET", pathOfCheckRuns(repository, commit)));
    const { answering: runs, failed, dropped } = sortAnsweringRuns(every, look.asked.certain);
    // A check that failed and said it could tell nothing refuses nothing: the next one may.
    const refusal = await findFirstRefusingRun({ reach, repository }, failed);
    if (refusal) {
      const position = failed.indexOf(refusal.run);
      return outcomeOfRefusedCheck(refusal, failed.slice(position + 1), [
        ...failed.slice(0, position),
        ...dropped,
      ]);
    }
    const patienceMs = timeoutMinutes * MS_PER_MINUTE;
    // Nothing judged a commit that no check was started for, however little time the project gives.
    if (runs.length === 0 && waitedMs >= Math.min(START_GRACE_MS, patienceMs)) {
      throw notJudged(commit, "no check was started for it.");
    }
    const slow = runs.find((run) => run.status !== "completed" || look.rerun.has(run.id));
    if (slow && waitedMs >= patienceMs) {
      const detail = `The check ${slow.name} at the remote did not end in ${timeoutMinutes} minutes.`;
      return { kind: "failed", gate: gateNameOfRun(slow), detail };
    }
    if (slow || runs.length === 0) return undefined;
    return this.settle(look, every, dropped, failed);
  }

  async judge(project: ProjectConfig, commit: CommitId): Promise<GateOutcome> {
    const asked = checksNamedBy(project);
    const started = this.now();
    const rerun = new Set<number>();
    for (;;) {
      const reach = await this.reach(project);
      const outcome = await this.look({ reach, asked, commit, rerun, waitedMs: this.now() - started });
      if (outcome) return outcome;
      await this.pause(POLL_MS);
    }
  }

  async standing(project: ProjectConfig, commit: CommitId): Promise<CommitStanding> {
    const { repository, certain } = checksNamedBy(project);
    const reach = await this.reach(project);
    const listed = await attempt(reach, "GET", pathOfCheckRuns(repository, commit));
    if (listed.kind === "answered")
      return standingOfCheckRuns({ reach, repository }, parseCheckRuns(listed.body), certain);
    if (STATUSES_OF_UNKNOWN_COMMIT.has(listed.status)) return { kind: "none" };
    throw listed.failure;
  }
}

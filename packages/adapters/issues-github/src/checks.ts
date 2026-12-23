import { setTimeout as sleep } from "node:timers/promises";
import { clipTo, type ProjectConfig, type RemoteChecks } from "@boros/application";
import {
  type CommitId,
  type GateOutcome,
  MAX_GATE_NAME_CHARS,
  MS_PER_MINUTE,
  MS_PER_SECOND,
} from "@boros/kernel";
import { z } from "zod";
import { CALL_TIMEOUT_MS, CREDENTIAL_TIMEOUT_MS, GITHUB_API } from "./constants.ts";
import { attempt, call, headersOf, type Reach } from "./rest.ts";
import { tokenFrom } from "./token.ts";

/** How often GitHub is asked whether the checks of a commit have ended. */
const POLL_MS = 15 * MS_PER_SECOND;

/** A forge starts the checks of a commit within seconds. Past this, no workflow is going to start one. */
const START_GRACE_MS = 3 * MS_PER_MINUTE;

/** The most checks of one commit that are read: the most GitHub gives at a time. */
const MAX_CHECKS = 100;

/** How much of the end of a log is brought back. What a report keeps of it is decided elsewhere. */
const LOG_TAIL_CHARS = 6_000;

/** The ways a check ends that do not refuse the work. */
const PASSING: ReadonlySet<string> = new Set(["success", "neutral", "skipped"]);

/**
 * The ways a check ends that say nothing of the work: the forge ended it, or never ran it. The
 * work is not refused for them: the forge is asked to run the check again.
 */
const NOT_JUDGED: ReadonlySet<string> = new Set(["cancelled", "startup_failure", "stale"]);

/**
 * What GitHub writes, in a line that says an error, in the log of a job that it ended for running
 * past its own time limit. It lists such a job as cancelled, and the job did judge the work: the
 * work hangs, or is too slow.
 */
const TIME_LIMIT_WORDS = "exceeded the maximum execution time";

/** The instant that starts each line of a log of GitHub, which says nothing to whoever reads why it failed. */
const STAMP = /^\d{4}-\d\d-\d\dT[\d:.]+Z /gm;

/** What starts the colours and styles that programs write for a terminal. A reader of a log needs none. */
const ESCAPE = String.fromCharCode(27);
const STYLE = new RegExp(`${ESCAPE}\\[[\\d;]*m`, "g");

/** How GitHub starts a line that says an error. The last one of a log ends the step that failed. */
const ERROR_MARK = "##[error]";

/**
 * What a check printed up to the error that ended it. After that line GitHub prints what it tidies
 * up, which is long and says nothing of why the check failed: left in, it would be the end of the
 * log, and the end is what is kept. A log that marks no error is kept whole.
 */
function upToFailure(log: string): string {
  const lines = log.split("\n");
  const last = lines.findLastIndex((line) => line.startsWith(ERROR_MARK));
  return last < 0 ? log : `${lines.slice(0, last + 1).join("\n")}\n`;
}

/** Whether the log of a job says that the forge ended it for running past its time limit. */
function ranOutOfTime(log: string): boolean {
  return log.split("\n").some((line) => line.startsWith(ERROR_MARK) && line.includes(TIME_LIMIT_WORDS));
}

const RunSchema = z.object({
  id: z.number().int(),
  name: z.string().min(1),
  status: z.string(),
  conclusion: z.string().nullable(),
  html_url: z.string().nullish(),
});
type Run = z.infer<typeof RunSchema>;
const RunsSchema = z.object({ check_runs: z.array(RunSchema) });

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

/** The last check of each name: a check that was run again answers for the earlier ones. */
function latest(runs: readonly Run[]): Run[] {
  const byName = new Map<string, Run>();
  // GitHub numbers the runs as it makes them, so the one that comes last by number is the newest.
  for (const run of [...runs].sort((one, other) => one.id - other.id)) byName.set(run.name, run);
  return [...byName.values()].sort((one, other) => one.name.localeCompare(other.name));
}

/**
 * What a check printed, without the instants that start its lines and without colours. GitHub
 * answers with the address of the log and not with the log: that address is read without the
 * secret, and only when it is reached the way the API is. Nothing when the log cannot be had: what
 * is said of the check stands without it.
 */
async function logOf(reach: Reach, repository: string, id: number): Promise<string> {
  const signal = AbortSignal.timeout(reach.timeoutMs);
  const asked = `${reach.api}/repos/${repository}/actions/jobs/${id}/logs`;
  const pointed = await fetch(asked, { headers: headersOf(reach), redirect: "manual", signal }).catch(
    () => undefined,
  );
  const location = pointed?.headers.get("location");
  if (!location) return "";
  const address = new URL(location, reach.api);
  // unobservable: a test has no address of the other kind that would answer
  if (address.protocol !== new URL(reach.api).protocol) return "";
  const log = await fetch(address, { redirect: "error", signal }).catch(() => undefined);
  if (!log?.ok) return "";
  return (await log.text()).replaceAll(STAMP, "").replaceAll(STYLE, "");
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

/**
 * The refusal of a check, with the end of what it printed up to its failure. The others are named
 * last, where the end of a long detail is kept, so that whoever mends the work knows of them before
 * the next round: the ones that refused it too, then the ones that the forge ended, of which
 * nobody asked whether they judged it.
 */
function refusalOf(run: Run, log: string, others: readonly Run[], dropped: readonly Run[]): GateOutcome {
  const tail = upToFailure(log).slice(-LOG_TAIL_CHARS);
  const said = tail === "" ? "" : `\nThe end of what it printed:\n${tail}`;
  const too = others.map((other) => other.name).join(", ");
  const also = too === "" ? "" : `\nThese checks refused the work too: ${too}.`;
  const rest = dropped.map((other) => `${other.name} (${other.conclusion})`).join(", ");
  const beside = rest === "" ? "" : `\nThese checks did not end well either: ${rest}.`;
  return {
    kind: "failed",
    gate: gateOf(run),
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
};

/**
 * The checks that GitHub runs on a commit, as one more gate of a project: the workflows of the
 * repository judge the work, on the machines of GitHub. boros waits, asks now and then, and reports
 * the first check that refused the work with the end of what it printed. A check that GitHub ended
 * without judging the work refuses nothing: GitHub is asked to run it again, and when it will not,
 * the judgement fails and blames nobody.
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
    // unobservable: a test would wait ten seconds for a program that says nothing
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
   * the commit.
   */
  private async settle(
    look: Look,
    every: readonly Run[],
    dropped: readonly Run[],
  ): Promise<GateOutcome | undefined> {
    const { reach, asked, commit } = look;
    const [first] = dropped;
    if (!first) return { kind: "passed" };
    for (const run of dropped) {
      const log = await logOf(reach, asked.repository, run.id);
      const beside = dropped.filter((each) => each !== run);
      if (ranOutOfTime(log)) return refusalOf(run, log, [], beside);
    }
    const ran = every.filter((run) => run.name === first.name).length;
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
    // Every run of each check and not only its newest: how many there are is how many times it was run.
    const path = `/repos/${repository}/commits/${commit}/check-runs?per_page=${MAX_CHECKS}&filter=all`;
    const every = RunsSchema.parse(await call(reach, "GET", path)).check_runs;
    const runs = latest(every);
    const unpassed = runs.filter((run) => run.status === "completed" && !PASSING.has(run.conclusion ?? ""));
    const dropped = unpassed.filter((run) => NOT_JUDGED.has(run.conclusion ?? ""));
    const [refused, ...others] = unpassed.filter((run) => !dropped.includes(run));
    if (refused) return refusalOf(refused, await logOf(reach, repository, refused.id), others, dropped);
    const patienceMs = timeoutMinutes * MS_PER_MINUTE;
    // Nothing judged a commit that no check was started for, however little time the project gives.
    if (runs.length === 0 && waitedMs >= Math.min(START_GRACE_MS, patienceMs)) {
      throw notJudged(commit, "no check was started for it.");
    }
    const slow = runs.find((run) => run.status !== "completed" || look.rerun.has(run.id));
    if (slow && waitedMs >= patienceMs) {
      const detail = `The check ${slow.name} at the remote did not end in ${timeoutMinutes} minutes.`;
      return { kind: "failed", gate: gateOf(slow), detail };
    }
    if (slow || runs.length === 0) return undefined;
    return this.settle(look, every, dropped);
  }

  async judge(project: ProjectConfig, commit: CommitId): Promise<GateOutcome> {
    const asked = project.checks;
    if (asked === undefined) throw new Error(`The project ${project.id} names no checks at its remote.`);
    const started = this.now();
    const rerun = new Set<number>();
    for (;;) {
      const reach = await this.reach(project);
      const outcome = await this.look({ reach, asked, commit, rerun, waitedMs: this.now() - started });
      if (outcome) return outcome;
      await this.pause(POLL_MS);
    }
  }
}

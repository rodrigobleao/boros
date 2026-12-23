import { setTimeout as sleep } from "node:timers/promises";
import type { ProjectConfig, RemoteChecks } from "@boros/application";
import { type CommitId, type GateOutcome, MS_PER_MINUTE, MS_PER_SECOND } from "@boros/kernel";
import { z } from "zod";
import { CALL_TIMEOUT_MS, CREDENTIAL_TIMEOUT_MS, GITHUB_API } from "./constants.ts";
import { call, headersOf, type Reach } from "./rest.ts";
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

/** The name that a refusal bears when no check can be named for it. */
const NO_CHECK = "checks";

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
 * The end of what a check printed up to its failure, without the instants that start its lines and
 * without colours. GitHub answers with
 * the address of the log and not with the log: that address is read without the secret, and only
 * when it is reached the way the API is. Nothing when the log cannot be had: the refusal stands
 * without it.
 */
async function logTail(reach: Reach, repository: string, id: number): Promise<string> {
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
  const plain = (await log.text()).replaceAll(STAMP, "").replaceAll(STYLE, "");
  return upToFailure(plain).slice(-LOG_TAIL_CHARS);
}

/**
 * The checks that GitHub runs on a commit, as one more gate of a project: the workflows of the
 * repository judge the work, on the machines of GitHub. boros waits, asks now and then, and reports
 * the first check that refused the work with the end of what it printed.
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

  /** What a call needs. The secret is asked of the program of the project each time, and kept nowhere. */
  private async reach(project: ProjectConfig): Promise<Reach> {
    const program = project.remote?.credentials ?? [];
    // unobservable: a test would wait ten seconds for a program that says nothing
    const asking = { machine: this.machine, timeoutMs: CREDENTIAL_TIMEOUT_MS };
    return { api: this.api, token: await tokenFrom(program, asking), timeoutMs: this.timeoutMs };
  }

  /**
   * The refusal of the first check that refused, with the end of what it printed. The others that
   * refused are named last, where the end of a long detail is kept, so that whoever mends the work
   * knows of them before the next round.
   */
  private async refusal(
    project: ProjectConfig,
    repository: string,
    run: Run,
    others: readonly Run[],
  ): Promise<GateOutcome> {
    const log = await logTail(await this.reach(project), repository, run.id);
    const where = run.html_url ? ` ${run.html_url}` : "";
    const said = log === "" ? "" : `\nThe end of what it printed:\n${log}`;
    const too = others.map((other) => other.name).join(", ");
    const also = too === "" ? "" : `\nThese checks refused the work too: ${too}.`;
    return {
      kind: "failed",
      gate: run.name,
      detail: `The check ${run.name} at the remote ended as ${run.conclusion}.${where}${said}${also}`,
    };
  }

  async judge(project: ProjectConfig, commit: CommitId): Promise<GateOutcome> {
    const asked = project.checks;
    if (asked === undefined) throw new Error(`The project ${project.id} names no checks at its remote.`);
    const { repository } = asked;
    const started = this.now();
    const path = `/repos/${repository}/commits/${commit}/check-runs?per_page=${MAX_CHECKS}`;
    for (;;) {
      const answered = RunsSchema.parse(await call(await this.reach(project), "GET", path));
      const runs = latest(answered.check_runs);
      const refusing = (run: Run) => run.status === "completed" && !PASSING.has(run.conclusion ?? "");
      const [refused, ...others] = runs.filter(refusing);
      if (refused) return this.refusal(project, repository, refused, others);
      const waited = this.now() - started;
      if (runs.length > 0 && runs.every((run) => run.status === "completed")) return { kind: "passed" };
      if (runs.length === 0 && waited >= START_GRACE_MS) {
        return {
          kind: "failed",
          gate: NO_CHECK,
          detail: `No check was started at the remote for the commit ${commit}.`,
        };
      }
      if (waited >= asked.timeoutMinutes * MS_PER_MINUTE) {
        const slow = runs.find((run) => run.status !== "completed")?.name ?? NO_CHECK;
        return {
          kind: "failed",
          gate: slow,
          detail: `The check ${slow} at the remote did not end in ${asked.timeoutMinutes} minutes.`,
        };
      }
      await this.pause(POLL_MS);
    }
  }
}

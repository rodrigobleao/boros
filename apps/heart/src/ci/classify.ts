import { z } from "zod";

/**
 * Why CI failed, from GitHub Actions' own records (FIX-97). A red check says nothing by itself: jobs that never got a
 * runner (billing, no runner, an outage) are not the code's fault, nor are jobs that failed before reaching the project's
 * own steps (a GitHub 5xx or a lost connection in checkout, boros#1421); a job that passes on a rerun of the same commit
 * is flaky, and only what remains is a code failure.
 */

// ---------- GitHub API payloads (validated at the boundary) ----------

const Step = z.object({ name: z.string(), conclusion: z.string().nullable().optional() });

const Job = z.object({
  id: z.number(),
  run_id: z.number(),
  run_attempt: z.number().optional(),
  name: z.string(),
  status: z.string(),
  conclusion: z.string().nullable(),
  started_at: z.string().nullable().optional(),
  completed_at: z.string().nullable().optional(),
  steps: z.array(Step).optional(),
});

const Run = z.object({
  id: z.number(),
  name: z.string().nullable().optional(),
  head_sha: z.string(),
  run_attempt: z.number().optional(),
  status: z.string().nullable(),
  conclusion: z.string().nullable(),
  run_started_at: z.string().nullable().optional(),
  created_at: z.string(),
});

const Annotation = z.object({
  annotation_level: z.string().nullable().optional(),
  title: z.string().nullable().optional(),
  message: z.string().nullable().optional(),
});

/** What the GitHub API returns about the CI of one commit: its workflow runs, their jobs (all attempts) and notes. */
export const CiPayloads = z.object({
  /** GET /repos/{o}/{r}/actions/runs?head_sha= */
  runs: z.object({ workflow_runs: z.array(Run) }),
  /** GET /repos/{o}/{r}/actions/runs/{id}/jobs?filter=all, one per run */
  jobs: z.array(z.object({ jobs: z.array(Job) })),
  /** GET /repos/{o}/{r}/check-runs/{job id}/annotations, keyed by job id */
  annotations: z.record(z.string(), z.array(Annotation)),
});
export type CiPayloads = z.infer<typeof CiPayloads>;

// ---------- the inspection: what the classifier reads ----------

export interface CiJob {
  /** The job's id, which is also its check run's id; absent in inspections built by hand. */
  id?: number;
  name: string;
  run: number;
  attempt: number;
  status: string;
  conclusion: string | null;
  /** Steps the job ran: 0 when no runner ever picked it up. */
  steps: number;
  failedSteps: string[];
  /** Annotation texts (the reason GitHub gives for a job that did not start, test failures…). */
  messages: string[];
  /** Annotations of failure level: failing tests, when the test reporter writes them. */
  failures: string[];
  /**
   * The job ran steps until the workflow's `timeout-minutes` stopped it (FIX-254): GitHub reports that as `cancelled`.
   * `step` is the step it was in.
   */
  timeout?: { minutes: number; step: string | null };
  /** When the job started and ended: an aggregate job starts only once the jobs it needs ended (boros#1421). */
  startedAt?: string;
  completedAt?: string;
  /**
   * Whether the job checked out the project's code (an `actions/checkout` step): an aggregate job that only reads the
   * results of the jobs it needs never does, so it cannot fail on the project's own code (boros#1421). Unknown when
   * the job ran no step.
   */
  checkedOut?: boolean;
}

/** A job that ran this long before it was cancelled hit its timeout; a shorter one was stopped from outside. */
export const TIMEOUT_MIN_SECONDS = 10 * 60;
const LIMIT_TEXT = /maximum execution time of (\d+) minutes?/i;

/** The limit a cancelled job ran into: GitHub's own annotation, else the minutes it ran (a limit is whole minutes). */
function timeoutOf(
  conclusion: string | null,
  steps: Array<{ name: string; conclusion?: string | null | undefined }>,
  seconds: number | null,
  notes: string[],
): CiJob["timeout"] {
  if (conclusion !== "cancelled" && conclusion !== "timed_out") return undefined;
  if (steps.length === 0) return undefined;
  const step = steps.find((s) => s.conclusion === "cancelled" || s.conclusion === "failure")?.name ?? null;
  const said = notes.map((n) => LIMIT_TEXT.exec(n)?.[1]).find((m) => m !== undefined);
  if (said !== undefined) return { minutes: Number(said), step };
  if (conclusion === "timed_out" && seconds !== null)
    return { minutes: Math.max(1, Math.round(seconds / 60)), step };
  if (seconds !== null && seconds >= TIMEOUT_MIN_SECONDS) return { minutes: Math.floor(seconds / 60), step };
  return undefined;
}

export interface CiInspection {
  sha: string | null;
  /** When the latest attempt of the commit's runs started; null without runs. */
  startedAt: string | null;
  jobs: CiJob[];
}

/** Turn raw GitHub payloads into an inspection. Throws when they do not have the expected shape. */
export function inspectionFrom(raw: unknown): CiInspection {
  const p = CiPayloads.parse(raw);
  const runs = p.runs.workflow_runs;
  const attemptOf = new Map(runs.map((r) => [r.id, r.run_attempt ?? 1]));
  const jobs: CiJob[] = p.jobs.flatMap((page) =>
    page.jobs.map((j) => {
      const notes = p.annotations[String(j.id)] ?? [];
      const steps = j.steps ?? [];
      const seconds =
        j.started_at && j.completed_at
          ? Math.round((Date.parse(j.completed_at) - Date.parse(j.started_at)) / 1000)
          : null;
      const texts = notes.map((a) => [a.title, a.message].filter(Boolean).join(": "));
      const timeout = timeoutOf(j.conclusion, steps, Number.isFinite(seconds) ? seconds : null, texts);
      return {
        id: j.id,
        name: j.name,
        run: j.run_id,
        attempt: j.run_attempt ?? attemptOf.get(j.run_id) ?? 1,
        status: j.status,
        conclusion: j.conclusion,
        steps: steps.length,
        failedSteps: steps
          .filter((s) => s.conclusion === "failure" || (timeout && s.conclusion === "cancelled"))
          .map((s) => s.name),
        ...(timeout ? { timeout } : {}),
        ...(j.started_at ? { startedAt: j.started_at } : {}),
        ...(j.completed_at ? { completedAt: j.completed_at } : {}),
        ...(steps.length > 0 ? { checkedOut: steps.some((s) => CHECKOUT_STEP.test(s.name)) } : {}),
        messages: texts.filter((m) => m !== ""),
        failures: notes
          .filter(
            (a) =>
              a.annotation_level === "failure" &&
              !INFRA_TEXT.test(`${a.message ?? ""}`) &&
              !GENERIC.test(`${a.message ?? ""}`) &&
              // A runner's own note (no title) on a network failure names no test; a test's title stays a test.
              !(!a.title && NETWORK.test(`${a.message ?? ""}`)),
          )
          .map((a) => (a.title || a.message || "").split("\n")[0]?.trim() ?? "")
          .filter((m) => m !== ""),
      };
    }),
  );
  const started = runs
    .map((r) => r.run_started_at ?? r.created_at)
    .sort()
    .at(-1);
  return { sha: runs[0]?.head_sha ?? null, startedAt: started ?? null, jobs };
}

// ---------- the verdict ----------

/** Why jobs did not run. */
export type InfraCause = "billing" | "no_runner" | "runner_lost" | "network" | "setup" | "not_started";

export type CiVerdict =
  | { kind: "none" }
  | { kind: "pending" }
  | { kind: "success" }
  /** Red, but nothing ran: never the card's fault. `action` is what the user can do about it. */
  | {
      kind: "infrastructure";
      cause: InfraCause;
      detail: string;
      action: string;
      signature: string;
      startedAt: string | null;
      /** Every red job was cancelled (or red only because of that): re-running them is the first answer (FIX-250). */
      cancelled?: true;
      /** The commit the CI belongs to. */
      sha?: string;
    }
  /** A job failed on an attempt and passed on another of the same commit. `green`: the latest attempt passed. */
  | { kind: "flaky"; green: boolean; jobs: string[]; signature: string; startedAt: string | null }
  /**
   * The code failed: `failing` names the failing tests (or jobs and steps when no test is named). `named` says which
   * (absent in verdicts built by hand: tests).
   */
  | {
      kind: "code";
      failing: string[];
      signature: string;
      startedAt: string | null;
      named?: "tests" | "jobs";
      /** Jobs that ran until their `timeout-minutes` stopped them (FIX-254): a hang or a slow test, the code's failure. */
      timeouts?: Array<{ job: string; minutes: number; step: string | null }>;
    };

const GOOD = new Set(["success", "skipped", "neutral"]);

const BILLING = /spending limit|payments? (have|has) failed|billing/i;
const NO_RUNNER =
  /no runner|could not find any runners|waiting for a runner|not acquired by runner|no hosted runner|runner .*offline|not been able to find a runner/i;
const RUNNER_LOST = /lost communication with the server|shutdown signal|runner .*(lost|stopped)/i;
/**
 * The network failed between the runner and a service (boros#1421): a GitHub 5xx, a connection GitHub refused or
 * dropped, a name that did not resolve, a timeout.
 */
const NETWORK =
  /returned error: 5\d\d|\b50[234] (Bad Gateway|Service Unavailable|Gateway Time-?out)\b|internal server error|failed to connect to \S+|could not resolve host|connection (timed out|reset|refused)|\b(ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN)\b|network timeout|operation timed out|RPC failed|early EOF/i;
const INFRA_TEXT = new RegExp(
  `${BILLING.source}|${NO_RUNNER.source}|${RUNNER_LOST.source}|job was not started`,
  "i",
);

/** GitHub's own note on any failed step or failed process: it names no test. */
const GENERIC =
  /^(Process completed with exit code \d+\.?|The process '[^']*' failed with exit code \d+\.?)$/;

/**
 * Steps that prepare the runner, before the project's own: GitHub's job setup and teardown, and the actions that check
 * out the code and install the toolchain (boros#1421). A job that failed only in them never reached the project.
 */
const SETUP_STEP =
  /^(Set up job|Complete job|Initialize containers|Stop containers|(Post )?Run (actions\/(checkout|setup-[\w-]+|cache|download-artifact)|pnpm\/action-setup)@)/i;
/** The step that checks out the project's code: a job without one never ran the project's code. */
const CHECKOUT_STEP = /\bactions\/checkout@/i;
/** Steps that fetch dependencies: the project's failure (a stale lockfile), unless the network failed under them. */
const INSTALL_STEP = /\b(pnpm|npm|yarn|bun) (install|ci)\b/i;

const ACTION: Record<InfraCause, string> = {
  billing:
    "Fix GitHub billing: Settings → Billing and plans (payment method or the Actions spending limit), or run CI on a self-hosted runner (docs/operations/flaky-tests-in-quarantine.md). boros re-runs CI by itself when jobs start again.",
  no_runner:
    "Check that a runner for the workflow's `runs-on` label is online (a self-hosted runner may be stopped). boros re-runs CI by itself when jobs start again.",
  runner_lost:
    "Usually a GitHub Actions hiccup; check https://www.githubstatus.com. boros re-runs CI by itself when jobs start again.",
  network:
    "GitHub or the network failed under the jobs (a 5xx, a refused connection, a timeout); check https://www.githubstatus.com. boros re-runs CI by itself when jobs start again.",
  setup:
    "The jobs failed while GitHub prepared the runner (checkout or toolchain setup), before the project's steps; check https://www.githubstatus.com. boros re-runs CI by itself when jobs start again.",
  not_started:
    "GitHub Actions did not start the jobs: check https://www.githubstatus.com and the repository's Actions settings. boros re-runs CI by itself when jobs start again.",
};

function infraCause(job: CiJob): InfraCause | null {
  const text = job.messages.join("\n");
  if (BILLING.test(text)) return "billing";
  if (NO_RUNNER.test(text)) return "no_runner";
  if (RUNNER_LOST.test(text)) return "runner_lost";
  // A job that ran until its timeout was stopped by its own limit, not from outside (FIX-254): the code's failure.
  if (job.timeout) return null;
  // A cancelled job was stopped from outside (no runner, a concurrency cancel, a lost runner): never the code's fault.
  if (job.conclusion === "cancelled") return "no_runner";
  if (job.steps === 0) return "not_started";
  if (job.conclusion === "startup_failure") return "not_started";
  // A job that failed only in setup steps never reached the project's own steps (boros#1421).
  const failed = job.failedSteps;
  const network = job.messages.some((m) => NETWORK.test(m));
  if (failed.length > 0 && failed.every((s) => SETUP_STEP.test(s))) return network ? "network" : "setup";
  // The network failed while it fetched the code or the dependencies, or with no step on record: not the project's.
  // A project step (tests, lint, build) that failed stays the project's failure, whatever its log says.
  if (network && failed.every((s) => SETUP_STEP.test(s) || INSTALL_STEP.test(s))) return "network";
  return null;
}

/** The latest attempt of every run. */
function latest(jobs: CiJob[]): CiJob[] {
  const top = new Map<number, number>();
  for (const j of jobs) top.set(j.run, Math.max(top.get(j.run) ?? 0, j.attempt));
  return jobs.filter((j) => j.attempt === top.get(j.run));
}

/** Classify the CI of one commit. */
export function classify(inspection: CiInspection | null): CiVerdict {
  if (!inspection || inspection.jobs.length === 0) return { kind: "none" };
  const current = latest(inspection.jobs);
  if (current.some((j) => j.status !== "completed")) return { kind: "pending" };
  const bad = current.filter((j) => !GOOD.has(j.conclusion ?? ""));
  const earlier = inspection.jobs.filter((j) => !current.includes(j));
  // A job is flaky only when it passed in the same workflow run (another attempt of it): a pass of a job with the same
  // name in another run (another trigger, another workflow) says nothing about this one.
  const passedOnce = (job: CiJob) =>
    inspection.jobs.some((j) => j.run === job.run && j.name === job.name && j.conclusion === "success");
  // A test that failed on an earlier attempt of the same job and fails again did not pass on the re-run: not flaky.
  const failedBefore = (job: CiJob) =>
    job.failures.some((t) =>
      earlier.some(
        (e) =>
          e.run === job.run && e.name === job.name && e.conclusion === "failure" && e.failures.includes(t),
      ),
    );
  if (bad.length === 0) {
    const flaky = [
      ...new Set(
        earlier
          .filter((j) => j.conclusion === "failure" && infraCause(j) === null && passedOnce(j))
          .map((j) => j.name),
      ),
    ].sort();
    return flaky.length > 0
      ? {
          kind: "flaky",
          green: true,
          jobs: flaky,
          signature: `flaky:${flaky.join(",")}`,
          startedAt: inspection.startedAt,
        }
      : { kind: "success" };
  }
  // An aggregate job ("ci" needing the others) fails only because jobs of its run were cancelled: it names no test and
  // carries no failure of its own, so the cancelled jobs are the cause, not the code.
  const cancelledRuns = new Set(bad.filter((j) => j.conclusion === "cancelled").map((j) => j.run));
  // The same for jobs of its run that failed for infrastructure reasons (boros#1421). A project job can also name no
  // test (its only note is the generic exit code) and start after an infrastructure failure when it was queued, so an
  // aggregate is told apart by two facts together: it never checked out the project's code, and it started only after
  // every other job of its run ended.
  const infraJobs = bad.filter((j) => j.conclusion !== "cancelled" && infraCause(j) !== null);
  const afterInfra = (j: CiJob) => {
    if (j.checkedOut !== false) return false;
    const start = j.startedAt ? Date.parse(j.startedAt) : Number.NaN;
    if (!Number.isFinite(start)) return false;
    const others = current.filter((o) => o.run === j.run && o !== j);
    return (
      infraJobs.some((i) => i.run === j.run && i !== j) &&
      others.every((o) => o.completedAt !== undefined && Date.parse(o.completedAt) <= start)
    );
  };
  const downstream = (j: CiJob) =>
    j.conclusion === "failure" && j.failures.length === 0 && (cancelledRuns.has(j.run) || afterInfra(j));
  const downstreamCause = (j: CiJob): InfraCause =>
    cancelledRuns.has(j.run)
      ? "no_runner"
      : (infraJobs.map((i) => (i.run === j.run ? infraCause(i) : null)).find((c) => c !== null) ??
        "not_started");
  // The aggregate of a run with a timed-out job is red only because of it: the timed-out job is the failure.
  const timedRuns = new Set(bad.filter((j) => j.timeout).map((j) => j.run));
  const echo = (j: CiJob) => downstream(j) && timedRuns.has(j.run);
  const infra = bad
    .filter((j) => !echo(j))
    .map((j) => ({ job: j, cause: infraCause(j) ?? (downstream(j) ? downstreamCause(j) : null) }));
  const code = infra.filter((x) => x.cause === null).map((x) => x.job);
  if (code.length === 0) {
    const causes = infra.map((x) => x.cause as InfraCause);
    const cause = (["billing", "no_runner", "runner_lost", "network", "setup", "not_started"] as const).find(
      (c) => causes.includes(c),
    ) as InfraCause;
    const said = [
      ...new Set(bad.flatMap((j) => j.messages).filter((m) => INFRA_TEXT.test(m) || NETWORK.test(m))),
    ];
    const detail =
      said[0] ??
      `${bad.length} job${bad.length === 1 ? "" : "s"} (${bad.map((j) => j.name).join(", ")}) ended ${bad[0]?.conclusion ?? "failed"} without CI running them to a result.`;
    // Cancelled from outside, not a runner outage: GitHub names no infrastructure cause, and either the aggregate job
    // failed because of them or a cancelled job had started. A runner outage (no steps, GitHub's own message) stays an
    // incident the cards wait on.
    const superseded =
      infra.every((x) => x.job.conclusion === "cancelled" || downstream(x.job)) &&
      !bad.some((j) => j.messages.some((m) => INFRA_TEXT.test(m))) &&
      bad.some((j) => downstream(j) || j.steps > 0);
    return {
      kind: "infrastructure",
      cause,
      detail,
      action: ACTION[cause],
      signature: `infra:${cause}`,
      startedAt: inspection.startedAt,
      ...(inspection.sha ? { sha: inspection.sha } : {}),
      ...(superseded ? { cancelled: true as const } : {}),
    };
  }
  if (code.every((j) => passedOnce(j) && !failedBefore(j))) {
    const names = [...new Set(code.map((j) => j.name))].sort();
    return {
      kind: "flaky",
      green: false,
      jobs: names,
      signature: `flaky:${names.join(",")}`,
      startedAt: inspection.startedAt,
    };
  }
  const timeouts = code.flatMap((j) => (j.timeout ? [{ job: j.name, ...j.timeout }] : []));
  const tests = [...new Set(code.flatMap((j) => j.failures))].sort();
  const failing =
    tests.length > 0
      ? tests
      : [
          ...new Set(
            code.flatMap((j) =>
              j.failedSteps.length > 0 ? j.failedSteps.map((s) => `${j.name} › ${s}`) : [j.name],
            ),
          ),
        ].sort();
  return {
    kind: "code",
    failing,
    signature: `code:${failing.join("|")}`,
    startedAt: inspection.startedAt,
    named: tests.length > 0 ? "tests" : "jobs",
    ...(timeouts.length > 0 ? { timeouts } : {}),
  };
}

/**
 * Whether a code failure is made only of tests already known flaky or quarantined (FIX-139): such a red run says
 * nothing new about the code (FIX-248). A failure that names only jobs and steps is never known flaky: a job that was
 * flaky once may still fail for real.
 */
export function onlyKnownFlaky(
  verdict: Extract<CiVerdict, { kind: "code" }>,
  knownFlaky: (test: string) => boolean,
): boolean {
  if (verdict.named === "jobs" || verdict.failing.length === 0) return false;
  return verdict.failing.every((t) => knownFlaky(t));
}

/** Whether jobs started (ran at least one step) in a run that started after `since`: GitHub Actions works again. */
export function ranSince(inspection: CiInspection | null, since: string): boolean {
  if (!inspection?.startedAt || Date.parse(inspection.startedAt) <= Date.parse(since)) return false;
  return latest(inspection.jobs).some((j) => j.steps > 0);
}

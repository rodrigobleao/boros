import { z } from "zod";
import type { Db } from "../db/database";

/** At most this many failed test names are kept per check run. */
const MAX_TESTS = 50;

/** A check run as recorded: one CI job on one commit, with the tests its log named as failed. */
export interface CiRunRecord {
  runId: number;
  card: string;
  branch: string;
  sha: string;
  job: string;
  conclusion: string;
  failedTests: string[];
  /** When the job started and finished, as GitHub reported it; null when it did not say. */
  startedAt: string | null;
  completedAt: string | null;
  /** How long the job ran, in milliseconds; null when either time is missing. */
  durationMs: number | null;
}

/** A check run to store. */
export interface CiRunInput {
  runId: number;
  job: string;
  sha: string;
  conclusion: string;
  failedTests: string[];
  startedAt?: string | null;
  completedAt?: string | null;
}

/** How many of a job's latest successful runs its median duration is read from. */
const MEDIAN_RUNS = 50;

/** The milliseconds between two ISO times; null when either is missing or unreadable, or the end is before the start. */
export function durationMs(startedAt: string | null, completedAt: string | null): number | null {
  if (!startedAt || !completedAt) return null;
  const ms = Date.parse(completedAt) - Date.parse(startedAt);
  return Number.isFinite(ms) && ms >= 0 ? ms : null;
}

/** A conclusion that fails the pull request. */
export function failedConclusion(conclusion: string | null): boolean {
  return conclusion === "failure" || conclusion === "timed_out";
}

interface Row {
  run_id: number;
  card_id: string;
  branch: string;
  sha: string;
  job: string;
  conclusion: string;
  failed_tests: string;
  started_at: string | null;
  completed_at: string | null;
}

const Tests = z.array(z.string());

/** A flaky test in quarantine (FIX-139), active until `expiresAt`. */
export interface Quarantine {
  repo: string;
  test: string;
  /** The FIX card that makes the test deterministic; null when none could be filed. */
  owner: string | null;
  since: string;
  expiresAt: string;
  /** How many times it entered quarantine. */
  entries: number;
  /** Flaky failures seen, the one that quarantined it included. */
  failures: number;
}

interface QuarantineRow {
  repo: string;
  test: string;
  owner_card: string | null;
  since: string;
  expires_at: string;
  entries: number;
  failures: number;
}

function toQuarantine(r: QuarantineRow): Quarantine {
  return {
    repo: r.repo,
    test: r.test,
    owner: r.owner_card,
    since: r.since,
    expiresAt: r.expires_at,
    entries: r.entries,
    failures: r.failures,
  };
}

/**
 * The CI record of the heart (HEART-29): every finished check run of a card's pull request, and the jobs and tests
 * found flaky. A job is flaky only on evidence: it failed and then passed on the same commit. A test that fails on
 * every run never has that evidence, so it is never marked flaky; nothing here ever skips a test.
 */
export class CiRecord {
  constructor(
    private readonly db: Db,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /**
   * Store finished check runs (a run already stored is updated). A success of a job that failed before on the same
   * commit marks that job, and the tests its failure named, flaky. Returns the jobs newly marked flaky.
   */
  record(project: string, repo: string, card: string, branch: string, runs: CiRunInput[]): string[] {
    return this.recordRuns(project, repo, card, branch, runs).jobs;
  }

  /**
   * Store finished check runs, as record() does, and say which jobs and tests this call found flaky: a job's success
   * already stored is not new evidence, so reading the same CI again finds nothing new.
   */
  recordRuns(
    project: string,
    repo: string,
    card: string,
    branch: string,
    runs: CiRunInput[],
  ): { jobs: string[]; tests: Array<{ test: string; job: string; sha: string }> } {
    const at = this.now().toISOString();
    const jobs: string[] = [];
    const tests: Array<{ test: string; job: string; sha: string }> = [];
    for (const r of runs) {
      const before = this.db.get<{ conclusion: string }>(
        "SELECT conclusion FROM ci_runs WHERE project = ? AND repo = ? AND run_id = ?",
        project,
        repo,
        r.runId,
      );
      // A run read again without test names (its log expired, or read from GitHub's annotations first) keeps the
      // names it was recorded with.
      this.db.run(
        `INSERT INTO ci_runs (project, repo, run_id, card_id, branch, sha, job, conclusion, failed_tests, recorded_at, started_at, completed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(project, repo, run_id) DO UPDATE SET conclusion = excluded.conclusion,
           started_at = COALESCE(excluded.started_at, ci_runs.started_at),
           completed_at = COALESCE(excluded.completed_at, ci_runs.completed_at),
           failed_tests = CASE WHEN excluded.failed_tests = '[]' THEN ci_runs.failed_tests ELSE excluded.failed_tests END,
           recorded_at = excluded.recorded_at`,
        project,
        repo,
        r.runId,
        card,
        branch,
        r.sha,
        r.job,
        r.conclusion,
        JSON.stringify(r.failedTests.slice(0, MAX_TESTS)),
        at,
        r.startedAt ?? null,
        r.completedAt ?? null,
      );
      if (r.conclusion !== "success" || before?.conclusion === "success") continue;
      const flaky = this.markIfFlaky(project, repo, r.job, r.sha, at);
      if (!flaky) continue;
      if (!jobs.includes(r.job)) jobs.push(r.job);
      for (const test of flaky)
        if (!tests.some((t) => t.test === test)) tests.push({ test, job: r.job, sha: r.sha });
    }
    return { jobs, tests };
  }

  /** Whether a test is quarantined now (FIX-139): entered quarantine and its expiry has not passed. */
  isQuarantined(project: string, repo: string, test: string, now: Date): boolean {
    const row = this.quarantineRow(project, repo, test);
    return row !== undefined && Date.parse(row.expires_at) > now.getTime();
  }

  /** A test's quarantine, active or expired; undefined when it never entered one. */
  quarantineOf(project: string, repo: string, test: string): Quarantine | undefined {
    const row = this.quarantineRow(project, repo, test);
    return row ? toQuarantine(row) : undefined;
  }

  /**
   * Put a flaky test in quarantine until `expiresAt`, owned by `owner` (kept from an earlier quarantine when null).
   * Returns the quarantine, and whether it entered now: a test already quarantined stays as it is.
   */
  quarantine(
    project: string,
    repo: string,
    test: string,
    owner: string | null,
    now: Date,
    expiresAt: Date,
  ): { quarantine: Quarantine; entered: boolean } {
    const before = this.quarantineRow(project, repo, test);
    if (before && Date.parse(before.expires_at) > now.getTime())
      return { quarantine: toQuarantine(before), entered: false };
    this.db.run(
      `INSERT INTO ci_quarantine (project, repo, test, owner_card, since, expires_at, entries, failures)
       VALUES (?, ?, ?, ?, ?, ?, 1, 1)
       ON CONFLICT(project, repo, test) DO UPDATE SET owner_card = COALESCE(excluded.owner_card, ci_quarantine.owner_card),
         since = excluded.since, expires_at = excluded.expires_at, entries = ci_quarantine.entries + 1,
         failures = ci_quarantine.failures + 1`,
      project,
      repo,
      test,
      owner,
      now.toISOString(),
      expiresAt.toISOString(),
    );
    return {
      quarantine: toQuarantine(this.quarantineRow(project, repo, test) as QuarantineRow),
      entered: true,
    };
  }

  /** Count one more flaky failure of a quarantined test; returns its quarantine. */
  countFailure(project: string, repo: string, test: string): Quarantine | undefined {
    this.db.run(
      "UPDATE ci_quarantine SET failures = failures + 1 WHERE project = ? AND repo = ? AND test = ?",
      project,
      repo,
      test,
    );
    return this.quarantineOf(project, repo, test);
  }

  /** The tests of a project quarantined now, soonest expiry first. */
  quarantined(project: string, now: Date): Quarantine[] {
    return this.db
      .all<QuarantineRow>(
        "SELECT * FROM ci_quarantine WHERE project = ? AND expires_at > ? ORDER BY expires_at, repo, test",
        project,
        now.toISOString(),
      )
      .map(toQuarantine);
  }

  private quarantineRow(project: string, repo: string, test: string): QuarantineRow | undefined {
    return this.db.get<QuarantineRow>(
      "SELECT * FROM ci_quarantine WHERE project = ? AND repo = ? AND test = ?",
      project,
      repo,
      test,
    );
  }

  /** Every check run recorded for a card, oldest first. */
  runs(project: string, card: string): CiRunRecord[] {
    return this.db
      .all<Row>(
        "SELECT run_id, card_id, branch, sha, job, conclusion, failed_tests, started_at, completed_at FROM ci_runs WHERE project = ? AND card_id = ? ORDER BY recorded_at, run_id",
        project,
        card,
      )
      .map(toRecord);
  }

  /**
   * The median duration, in milliseconds, of a job's latest successful runs that recorded both times; null when
   * there are none.
   */
  medianDurationMs(project: string, repo: string, job: string): number | null {
    const durations = this.db
      .all<{ started_at: string; completed_at: string }>(
        `SELECT started_at, completed_at FROM ci_runs
         WHERE project = ? AND repo = ? AND job = ? AND conclusion = 'success'
           AND started_at IS NOT NULL AND completed_at IS NOT NULL
         ORDER BY recorded_at DESC LIMIT ?`,
        project,
        repo,
        job,
        MEDIAN_RUNS,
      )
      .map((r) => durationMs(r.started_at, r.completed_at))
      .filter((d): d is number => d !== null)
      .sort((a, b) => a - b);
    if (durations.length === 0) return null;
    const mid = Math.floor(durations.length / 2);
    return durations.length % 2 === 1
      ? (durations[mid] as number)
      : ((durations[mid - 1] as number) + (durations[mid] as number)) / 2;
  }

  /** Whether a job of a repository is known flaky. */
  isFlakyJob(project: string, repo: string, job: string): boolean {
    return this.isFlaky(project, repo, "job", job);
  }

  /** Whether a test of a repository is known flaky. */
  isFlakyTest(project: string, repo: string, test: string): boolean {
    return this.isFlaky(project, repo, "test", test);
  }

  private isFlaky(project: string, repo: string, kind: "job" | "test", name: string): boolean {
    return (
      this.db.get<{ n: number }>(
        "SELECT 1 AS n FROM ci_flaky WHERE project = ? AND repo = ? AND kind = ? AND name = ?",
        project,
        repo,
        kind,
        name,
      ) !== undefined
    );
  }

  /**
   * Mark a job flaky when it both failed and passed on `sha`, with the tests its failures named. Returns those tests
   * (empty when the failures named none), or null when the job did not fail on `sha`.
   */
  private markIfFlaky(project: string, repo: string, job: string, sha: string, at: string): string[] | null {
    const failures = this.db
      .all<Row>(
        "SELECT run_id, card_id, branch, sha, job, conclusion, failed_tests, started_at, completed_at FROM ci_runs WHERE project = ? AND repo = ? AND job = ? AND sha = ?",
        project,
        repo,
        job,
        sha,
      )
      .map(toRecord)
      .filter((r) => failedConclusion(r.conclusion));
    if (failures.length === 0) return null;
    const mark = (kind: "job" | "test", name: string) =>
      this.db.run(
        "INSERT OR IGNORE INTO ci_flaky (project, repo, kind, name, sha, marked_at) VALUES (?, ?, ?, ?, ?, ?)",
        project,
        repo,
        kind,
        name,
        sha,
        at,
      );
    mark("job", job);
    const tests = [...new Set(failures.flatMap((f) => f.failedTests))];
    for (const test of tests) mark("test", test);
    return tests;
  }
}

function toRecord(row: Row): CiRunRecord {
  let failedTests: string[] = [];
  try {
    const parsed = Tests.safeParse(JSON.parse(row.failed_tests));
    if (parsed.success) failedTests = parsed.data;
  } catch {
    // A row written by hand or truncated: its run stays recorded, without test names.
    failedTests = [];
  }
  return {
    runId: row.run_id,
    card: row.card_id,
    branch: row.branch,
    sha: row.sha,
    job: row.job,
    conclusion: row.conclusion,
    failedTests,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    durationMs: durationMs(row.started_at, row.completed_at),
  };
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI colour codes are control characters.
const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;
/** GitHub Actions prefixes every log line with its time. */
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z\s?/;

/** A CI log line without its colour codes and GitHub's timestamp prefix. */
export function cleanLogLine(line: string): string {
  return line.replace(ANSI, "").replace(TIMESTAMP, "").trimEnd();
}

/** How common test runners name a failed test, one capture group each. */
const FAILED_TEST_PATTERNS: RegExp[] = [
  // vitest: " FAIL  src/a.test.ts > suite > name"
  /^\s*FAIL\s+(\S+\s+>\s+.+?)\s*(?:\[[^\]]*\])?\s*$/,
  // jest: "  ● suite › name"
  /^\s*●\s+(.+›.+?)\s*$/,
  // pytest: "FAILED tests/test_a.py::test_b - AssertionError"
  /^\s*FAILED\s+(\S+::\S+)/,
  // go test: "--- FAIL: TestName (0.01s)"
  /^\s*--- FAIL:\s+(\S+)/,
  // cargo test: "test module::name ... FAILED"
  /^\s*test\s+(\S+)\s+\.\.\.\s+FAILED\s*$/,
];

/**
 * The tests a CI log names as failed, best effort: vitest, jest, pytest, go and cargo output. Empty when none is
 * found; never a guess.
 */
export function failedTests(log: string): string[] {
  const found = new Set<string>();
  for (const raw of log.split("\n")) {
    const line = cleanLogLine(raw);
    for (const pattern of FAILED_TEST_PATTERNS) {
      const name = pattern.exec(line)?.[1]?.trim();
      if (name) {
        found.add(name);
        break;
      }
    }
    if (found.size >= MAX_TESTS) break;
  }
  return [...found];
}

/**
 * The file a failed test's name starts with (vitest's `src/a.test.ts > suite > name`, pytest's `tests/a.py::test`), or
 * null when the name carries none (jest, go, cargo): a quarantine's owner card needs a file to fix.
 */
export function testFile(test: string): string | null {
  const head = test.split(/\s+>\s+|::/)[0]?.trim() ?? "";
  if (head.startsWith("/") || head.split("/").includes("..")) return null;
  return /^[\w.@/-]+\.[A-Za-z0-9]+$/.test(head) ? head : null;
}

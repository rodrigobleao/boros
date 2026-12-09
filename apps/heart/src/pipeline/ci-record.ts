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
}

const Tests = z.array(z.string());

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
  record(
    project: string,
    repo: string,
    card: string,
    branch: string,
    runs: Array<{ runId: number; job: string; sha: string; conclusion: string; failedTests: string[] }>,
  ): string[] {
    const at = this.now().toISOString();
    const flaky: string[] = [];
    for (const r of runs) {
      this.db.run(
        `INSERT INTO ci_runs (project, repo, run_id, card_id, branch, sha, job, conclusion, failed_tests, recorded_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(project, repo, run_id) DO UPDATE SET conclusion = excluded.conclusion,
           failed_tests = excluded.failed_tests, recorded_at = excluded.recorded_at`,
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
      );
      if (r.conclusion === "success" && this.markIfFlaky(project, repo, r.job, r.sha, at)) flaky.push(r.job);
    }
    return flaky;
  }

  /** Every check run recorded for a card, oldest first. */
  runs(project: string, card: string): CiRunRecord[] {
    return this.db
      .all<Row>(
        "SELECT run_id, card_id, branch, sha, job, conclusion, failed_tests FROM ci_runs WHERE project = ? AND card_id = ? ORDER BY recorded_at, run_id",
        project,
        card,
      )
      .map(toRecord);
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

  /** Mark a job flaky when it both failed and passed on `sha`, with the tests its failures named. */
  private markIfFlaky(project: string, repo: string, job: string, sha: string, at: string): boolean {
    const failures = this.db
      .all<Row>(
        "SELECT run_id, card_id, branch, sha, job, conclusion, failed_tests FROM ci_runs WHERE project = ? AND repo = ? AND job = ? AND sha = ?",
        project,
        repo,
        job,
        sha,
      )
      .map(toRecord)
      .filter((r) => failedConclusion(r.conclusion));
    if (failures.length === 0) return false;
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
    for (const test of new Set(failures.flatMap((f) => f.failedTests))) mark("test", test);
    return true;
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

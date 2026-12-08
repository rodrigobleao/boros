import type { Db } from "../db/database";

/** One attempt of one case: graded by outcome only; tokens, cost and duration are recorded, not graded. */
export interface AttemptResult {
  attempt: number;
  passed: boolean;
  checksPassed: boolean;
  hiddenPassed: boolean;
  changedFiles: string[];
  /** Changed files outside the expected file set. */
  unexpectedFiles: string[];
  /** The fang's report status, or null when it gave none. */
  reportStatus: string | null;
  tokens: number;
  costUsd: number;
  durationMs: number;
  /** Why the attempt could not be graded normally (a failed checkout, a crashed session). */
  error: string | null;
}

export interface CaseResult {
  id: string;
  /** 1 when the first attempt passed, else 0. */
  passAt1: number;
  /** 1 when all k attempts passed, else 0. */
  passHatK: number;
  attempts: AttemptResult[];
}

export interface SuiteResult {
  runId: string;
  selection: string;
  tuning: boolean;
  brainVersion: string;
  runtime: string;
  model: string;
  k: number;
  /** Means over the cases. */
  passAt1: number;
  passHatK: number;
  cases: CaseResult[];
  startedAt: string;
  endedAt: string;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS eval_runs (
  id TEXT PRIMARY KEY,
  selection TEXT NOT NULL,
  tuning INTEGER NOT NULL,
  brain_version TEXT NOT NULL,
  runtime TEXT NOT NULL,
  model TEXT NOT NULL,
  k INTEGER NOT NULL,
  pass_at_1 REAL NOT NULL,
  pass_hat_k REAL NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS eval_case_results (
  run_id TEXT NOT NULL REFERENCES eval_runs(id) ON DELETE CASCADE,
  case_id TEXT NOT NULL,
  pass_at_1 REAL NOT NULL,
  pass_hat_k REAL NOT NULL,
  PRIMARY KEY (run_id, case_id)
);
CREATE TABLE IF NOT EXISTS eval_attempts (
  run_id TEXT NOT NULL REFERENCES eval_runs(id) ON DELETE CASCADE,
  case_id TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  passed INTEGER NOT NULL,
  checks_passed INTEGER NOT NULL,
  hidden_passed INTEGER NOT NULL,
  changed_files TEXT NOT NULL,
  unexpected_files TEXT NOT NULL,
  report_status TEXT,
  tokens INTEGER NOT NULL,
  cost_usd REAL NOT NULL,
  duration_ms INTEGER NOT NULL,
  error TEXT,
  PRIMARY KEY (run_id, case_id, attempt)
);
`;

/** Eval results in the heart's SQLite database: per suite run, per case and per attempt. */
export class EvalStore {
  constructor(private readonly db: Db) {
    db.raw.exec(SCHEMA);
  }

  save(r: SuiteResult): void {
    this.db.tx(() => {
      this.db.run(
        `INSERT INTO eval_runs (id, selection, tuning, brain_version, runtime, model, k, pass_at_1, pass_hat_k,
           started_at, ended_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        r.runId,
        r.selection,
        r.tuning ? 1 : 0,
        r.brainVersion,
        r.runtime,
        r.model,
        r.k,
        r.passAt1,
        r.passHatK,
        r.startedAt,
        r.endedAt,
      );
      for (const c of r.cases) {
        this.db.run(
          "INSERT INTO eval_case_results (run_id, case_id, pass_at_1, pass_hat_k) VALUES (?, ?, ?, ?)",
          r.runId,
          c.id,
          c.passAt1,
          c.passHatK,
        );
        for (const a of c.attempts)
          this.db.run(
            `INSERT INTO eval_attempts (run_id, case_id, attempt, passed, checks_passed, hidden_passed, changed_files,
               unexpected_files, report_status, tokens, cost_usd, duration_ms, error)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            r.runId,
            c.id,
            a.attempt,
            a.passed ? 1 : 0,
            a.checksPassed ? 1 : 0,
            a.hiddenPassed ? 1 : 0,
            JSON.stringify(a.changedFiles),
            JSON.stringify(a.unexpectedFiles),
            a.reportStatus,
            a.tokens,
            a.costUsd,
            a.durationMs,
            a.error,
          );
      }
    });
  }

  /** The stored suite runs, newest first. */
  runs(): Array<{
    id: string;
    selection: string;
    tuning: boolean;
    brainVersion: string;
    runtime: string;
    model: string;
    k: number;
    passAt1: number;
    passHatK: number;
  }> {
    return this.db
      .all<{
        id: string;
        selection: string;
        tuning: number;
        brain_version: string;
        runtime: string;
        model: string;
        k: number;
        pass_at_1: number;
        pass_hat_k: number;
      }>("SELECT * FROM eval_runs ORDER BY started_at DESC, rowid DESC")
      .map((r) => ({
        id: r.id,
        selection: r.selection,
        tuning: r.tuning === 1,
        brainVersion: r.brain_version,
        runtime: r.runtime,
        model: r.model,
        k: r.k,
        passAt1: r.pass_at_1,
        passHatK: r.pass_hat_k,
      }));
  }

  /** Per-case results of one run. */
  caseResults(runId: string): Array<{ id: string; passAt1: number; passHatK: number; attempts: number }> {
    return this.db
      .all<{ case_id: string; pass_at_1: number; pass_hat_k: number; attempts: number }>(
        `SELECT c.case_id, c.pass_at_1, c.pass_hat_k,
           (SELECT COUNT(*) FROM eval_attempts a WHERE a.run_id = c.run_id AND a.case_id = c.case_id) AS attempts
         FROM eval_case_results c WHERE c.run_id = ? ORDER BY c.case_id`,
        runId,
      )
      .map((r) => ({ id: r.case_id, passAt1: r.pass_at_1, passHatK: r.pass_hat_k, attempts: r.attempts }));
  }
}

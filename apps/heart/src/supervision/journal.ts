import { AttemptState, LadderStep } from "@boros/shared";
import type { Db } from "../db/database";
import type { StepRecord } from "./types";

/** Where the ladder's steps are recorded, per attempt. */
export interface StepJournal {
  record(step: StepRecord): void;
  /** The attempt's steps, oldest first. */
  steps(attempt: string): StepRecord[];
}

interface Row {
  attempt: string;
  step: string;
  state: string;
  reason: string;
  at: string;
}

/** The journal in the state database (table supervision_steps), so a restarted heart keeps each attempt's steps. */
export class DbStepJournal implements StepJournal {
  constructor(private readonly db: Db) {}

  record(s: StepRecord): void {
    this.db.run(
      "INSERT INTO supervision_steps(attempt, step, state, reason, at) VALUES (?, ?, ?, ?, ?)",
      s.attempt,
      s.step,
      s.state,
      s.reason,
      new Date(s.at).toISOString(),
    );
  }

  steps(attempt: string): StepRecord[] {
    const rows = this.db.all<Row>(
      "SELECT attempt, step, state, reason, at FROM supervision_steps WHERE attempt = ? ORDER BY id",
      attempt,
    );
    // Rows are storage: validate them rather than trust their text.
    return rows.map((r) => ({
      attempt: r.attempt,
      step: LadderStep.parse(r.step),
      state: AttemptState.parse(r.state),
      reason: r.reason,
      at: Date.parse(r.at),
    }));
  }
}

/** A journal kept in memory, for sessions without a database (tests, demo). */
export class MemoryStepJournal implements StepJournal {
  private readonly byAttempt = new Map<string, StepRecord[]>();

  record(s: StepRecord): void {
    const list = this.byAttempt.get(s.attempt) ?? [];
    list.push(s);
    this.byAttempt.set(s.attempt, list);
  }

  steps(attempt: string): StepRecord[] {
    return [...(this.byAttempt.get(attempt) ?? [])];
  }

  /** Every step of every attempt, oldest first per attempt (tests read a session's attempts with it). */
  all(): StepRecord[] {
    return [...this.byAttempt.values()].flat().sort((a, b) => a.at - b.at);
  }
}

import type { Migration } from "./migration";

/**
 * Indexes for the queries that filter sessions, messages, the ledger, runs, quota readings and notifications by
 * project, card, session or time (FIX-120). SQLite is synchronous on the heart's thread, so every scan here held the
 * event loop. Additive only.
 */
export const migration: Migration = {
  version: 22,
  sql: `
    CREATE INDEX IF NOT EXISTS sessions_card ON sessions(project, card_id, kind, started_at);
    CREATE INDEX IF NOT EXISTS sessions_project_started ON sessions(project, started_at);
    CREATE INDEX IF NOT EXISTS sessions_project_kind_started ON sessions(project, kind, started_at);
    CREATE INDEX IF NOT EXISTS sessions_project_kind_ended ON sessions(project, kind, ended_at);
    CREATE INDEX IF NOT EXISTS sessions_started ON sessions(started_at);
    CREATE INDEX IF NOT EXISTS sessions_ended ON sessions(ended_at);
    CREATE INDEX IF NOT EXISTS messages_user ON messages(session_id) WHERE role = 'user';
    CREATE INDEX IF NOT EXISTS llm_calls_at ON llm_calls(at);
    CREATE INDEX IF NOT EXISTS llm_calls_project_at ON llm_calls(project, at);
    CREATE INDEX IF NOT EXISTS sessions_by_card ON sessions(card_id, started_at);
    CREATE INDEX IF NOT EXISTS runs_burn ON runs(ended_at)
      WHERE window_pct_start IS NOT NULL AND window_pct_end IS NOT NULL AND duration_ms > 60000;
    CREATE INDEX IF NOT EXISTS usage_session_reset ON usage(session_resets_at);
    CREATE INDEX IF NOT EXISTS usage_weekly_reset ON usage(weekly_resets_at);
    CREATE INDEX IF NOT EXISTS notifications_event_url ON notifications(event, url, at);
  `,
};

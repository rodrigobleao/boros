/** Append-only. Never edit a migration that has shipped; add a new one. */
export const MIGRATIONS: Array<{ version: number; sql: string }> = [
  {
    version: 1,
    sql: `
      CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);

      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        project TEXT,
        kind TEXT NOT NULL,
        state TEXT NOT NULL,
        title TEXT NOT NULL,
        card_id TEXT,
        runtime TEXT NOT NULL,
        tier TEXT NOT NULL,
        role TEXT NOT NULL,
        cost_usd REAL NOT NULL DEFAULT 0,
        runtime_session_id TEXT,
        started_at TEXT NOT NULL,
        ended_at TEXT
      );
      CREATE INDEX sessions_project ON sessions(project, state);

      CREATE TABLE messages (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id),
        role TEXT NOT NULL,
        text TEXT NOT NULL,
        at TEXT NOT NULL
      );
      CREATE INDEX messages_session ON messages(session_id, at);

      CREATE TABLE cards (
        project TEXT NOT NULL,
        id TEXT NOT NULL,
        status TEXT NOT NULL,
        risk TEXT NOT NULL,
        json TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (project, id)
      );

      CREATE TABLE runs (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        project TEXT,
        card_id TEXT,
        runtime TEXT NOT NULL,
        model TEXT NOT NULL,
        cost_usd REAL NOT NULL DEFAULT 0,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        cache_read_tokens INTEGER NOT NULL DEFAULT 0,
        cache_write_tokens INTEGER NOT NULL DEFAULT 0,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        window_pct_start REAL,
        window_pct_end REAL,
        brain_version TEXT,
        started_at TEXT NOT NULL,
        ended_at TEXT
      );
      CREATE INDEX runs_project ON runs(project, started_at);

      CREATE TABLE usage (
        at TEXT NOT NULL,
        runtime TEXT NOT NULL,
        session_pct REAL,
        session_resets_at TEXT,
        weekly_pct REAL,
        weekly_resets_at TEXT,
        source TEXT NOT NULL
      );
      CREATE INDEX usage_runtime ON usage(runtime, at);

      CREATE TABLE notifications (
        id TEXT PRIMARY KEY,
        event TEXT NOT NULL,
        priority TEXT NOT NULL,
        period TEXT NOT NULL,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        url TEXT,
        pushed INTEGER NOT NULL,
        read INTEGER NOT NULL DEFAULT 0,
        at TEXT NOT NULL
      );

      CREATE TABLE push_subscriptions (endpoint TEXT PRIMARY KEY, json TEXT NOT NULL, created_at TEXT NOT NULL);

      CREATE TABLE passkeys (
        id TEXT PRIMARY KEY,
        public_key TEXT NOT NULL,
        counter INTEGER NOT NULL,
        transports TEXT,
        device TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE auth_sessions (token TEXT PRIMARY KEY, passkey_id TEXT NOT NULL, created_at TEXT NOT NULL, elevated_until TEXT);

      CREATE TABLE eats (
        project TEXT PRIMARY KEY,
        state TEXT NOT NULL,
        reason TEXT,
        started_at TEXT NOT NULL
      );

      CREATE TABLE leases (project TEXT NOT NULL, card_id TEXT NOT NULL, scopes TEXT NOT NULL, started_at TEXT NOT NULL, PRIMARY KEY (project, card_id));

      CREATE TABLE merge_queue (
        project TEXT NOT NULL,
        card_id TEXT NOT NULL,
        pr_url TEXT NOT NULL,
        state TEXT NOT NULL,
        enqueued_at TEXT NOT NULL,
        PRIMARY KEY (project, card_id)
      );

      -- Evidence for the catalog: every merged card, with the catalog items its repository had adopted.
      CREATE TABLE catalog_usage (
        project TEXT NOT NULL,
        card_id TEXT NOT NULL,
        items TEXT NOT NULL,
        first_pass INTEGER NOT NULL,
        merged_at TEXT NOT NULL,
        PRIMARY KEY (project, card_id)
      );
    `,
  },
  {
    // The catalog became "prey" (ADR 0018): its table and its project's slug follow.
    version: 2,
    sql: `
      ALTER TABLE catalog_usage RENAME TO prey_usage;
      UPDATE prey_usage SET project = 'boros-prey' WHERE project = 'boros-catalog';
      UPDATE sessions SET project = 'boros-prey' WHERE project = 'boros-catalog';
      UPDATE cards SET project = 'boros-prey' WHERE project = 'boros-catalog';
      UPDATE runs SET project = 'boros-prey' WHERE project = 'boros-catalog';
      UPDATE leases SET project = 'boros-prey' WHERE project = 'boros-catalog';
      UPDATE eats SET project = 'boros-prey' WHERE project = 'boros-catalog';
      UPDATE merge_queue SET project = 'boros-prey' WHERE project = 'boros-catalog';
    `,
  },
  {
    // The decision ledger (ADR 0025): researched and reported decisions, linked to their card.
    version: 3,
    sql: `
      CREATE TABLE decisions (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        project TEXT NOT NULL,
        card_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX decisions_project ON decisions(project, card_id);
      CREATE INDEX decisions_kind ON decisions(kind);
    `,
  },
  {
    // Audit instead of approval (ADR 0026): notification levels, the undo log of head actions and the digest.
    version: 4,
    sql: `
      ALTER TABLE notifications RENAME COLUMN priority TO level;
      UPDATE notifications SET level = CASE level
        WHEN 'low' THEN 'passive' WHEN 'medium' THEN 'active' WHEN 'high' THEN 'time_sensitive' ELSE level END;

      CREATE TABLE undo_log (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        project TEXT NOT NULL,
        card_id TEXT NOT NULL,
        action TEXT NOT NULL,
        summary TEXT NOT NULL,
        undoable INTEGER NOT NULL,
        before_json TEXT,
        at TEXT NOT NULL,
        undone_at TEXT,
        undo_note TEXT
      );
      CREATE INDEX undo_log_project ON undo_log(project, undone_at);

      CREATE TABLE digest_items (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        project TEXT NOT NULL,
        kind TEXT NOT NULL,
        ref TEXT NOT NULL,
        card_id TEXT,
        title TEXT NOT NULL,
        detail TEXT NOT NULL,
        created_at TEXT NOT NULL,
        acknowledged_at TEXT,
        resolved INTEGER NOT NULL DEFAULT 0,
        UNIQUE (project, kind, ref)
      );
      CREATE INDEX digest_items_open ON digest_items(project, acknowledged_at);

      CREATE TABLE digests (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        project TEXT NOT NULL,
        day TEXT NOT NULL,
        sent_at TEXT NOT NULL,
        items INTEGER NOT NULL,
        opened_at TEXT
      );
      CREATE INDEX digests_project ON digests(project, day);

      CREATE TABLE digest_audits (
        project TEXT NOT NULL,
        day TEXT NOT NULL,
        decision TEXT NOT NULL,
        verdict TEXT NOT NULL,
        at TEXT NOT NULL
      );
      CREATE INDEX digest_audits_project ON digest_audits(project, day);
    `,
  },
  {
    // Several head chats per project (ADR 0027): which sessions are chats, of what kind, and whether still open.
    version: 5,
    sql: `
      CREATE TABLE head_chats (
        session_id TEXT PRIMARY KEY,
        project TEXT NOT NULL,
        kind TEXT NOT NULL,
        card_id TEXT,
        title_source TEXT NOT NULL DEFAULT 'default',
        archived_at TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX head_chats_project ON head_chats(project, archived_at);
      INSERT INTO head_chats (session_id, project, kind, card_id, title_source, archived_at, created_at)
        SELECT s.id, s.project, 'boros', NULL, 'default', NULL, s.started_at FROM sessions s
        WHERE s.kind = 'head' AND s.project IS NOT NULL
          AND s.started_at = (SELECT MAX(x.started_at) FROM sessions x WHERE x.kind = 'head' AND x.project = s.project);
    `,
  },
  {
    // lick all (ADR 0030): each project's interview queue, its order, skips and open interviews survive a restart.
    version: 6,
    sql: `
      CREATE TABLE interview_queues (
        project TEXT PRIMARY KEY,
        lane TEXT NOT NULL,
        mode TEXT NOT NULL,
        state TEXT NOT NULL,
        started_at TEXT NOT NULL
      );
      CREATE TABLE interview_entries (
        project TEXT NOT NULL,
        card_id TEXT NOT NULL,
        title TEXT NOT NULL,
        position INTEGER NOT NULL,
        state TEXT NOT NULL,
        skips INTEGER NOT NULL DEFAULT 0,
        session_id TEXT,
        PRIMARY KEY (project, card_id)
      );
      CREATE INDEX interview_entries_session ON interview_entries(session_id);
    `,
  },
  {
    // An interview whose turn the runtime refused for quota: what it waits on and what to send it again (JSON).
    version: 7,
    sql: `ALTER TABLE interview_entries ADD COLUMN quota_pause TEXT;`,
  },
  {
    // An autonomous interview whose head actions failed: the retries it had in a row, and why it gave up (FIX-25).
    version: 8,
    sql: `
      ALTER TABLE interview_entries ADD COLUMN action_retries INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE interview_entries ADD COLUMN gave_up TEXT;
    `,
  },
  {
    // The usage ledger: one row per model call, in the OpenTelemetry GenAI shape. A NULL cost is unknown.
    version: 9,
    sql: `
      CREATE TABLE llm_calls (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        semconv_version TEXT NOT NULL,
        at TEXT NOT NULL,
        provider TEXT NOT NULL,
        runtime TEXT NOT NULL,
        request_model TEXT NOT NULL,
        response_model TEXT,
        input_tokens INTEGER NOT NULL,
        output_tokens INTEGER NOT NULL,
        cache_read_input_tokens INTEGER NOT NULL,
        cache_creation_input_tokens INTEGER NOT NULL,
        cache_creation_1h_input_tokens INTEGER NOT NULL,
        reasoning_output_tokens INTEGER,
        web_search_requests INTEGER NOT NULL,
        latency_ms INTEGER,
        project TEXT,
        card_id TEXT,
        card_type TEXT,
        session_id TEXT NOT NULL,
        phase TEXT NOT NULL,
        attempt INTEGER NOT NULL,
        outcome TEXT,
        source TEXT NOT NULL,
        cost_usd REAL,
        cost_source TEXT,
        table_cost_usd REAL,
        price_table_version TEXT NOT NULL
      );
      CREATE INDEX llm_calls_card ON llm_calls(project, card_id, phase);
      CREATE INDEX llm_calls_phase ON llm_calls(phase, card_type);
    `,
  },
  {
    // Card ids the heart assigned (FIX-26): reserved before the issue exists, so two writers never get the same one.
    version: 10,
    sql: `CREATE TABLE card_ids (project TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY (project, id));`,
  },
  {
    // Each eat and lick all, and its summary frozen when it ends (UI-35). `cards`: the cards a lick all queued;
    // `failures`: its interviews that failed (JSON arrays). `summary` is null until the run ends.
    version: 11,
    sql: `
      CREATE TABLE run_summaries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project TEXT NOT NULL,
        kind TEXT NOT NULL,
        started_at TEXT NOT NULL,
        ended_at TEXT,
        cards TEXT NOT NULL DEFAULT '[]',
        failures TEXT NOT NULL DEFAULT '[]',
        summary TEXT,
        seen_at TEXT
      );
      CREATE INDEX run_summaries_open ON run_summaries(project, kind, ended_at);
    `,
  },
  {
    // A blocked card's recovery (ADR 0040): its last cause, the automatic retries per cause (JSON), why it stopped,
    // when its next automatic retry is due (NULL: none pending) and, without one, why not.
    version: 12,
    sql: `
      CREATE TABLE card_recovery (
        project TEXT NOT NULL,
        card_id TEXT NOT NULL,
        cause TEXT NOT NULL,
        attempts TEXT NOT NULL,
        reason TEXT NOT NULL,
        stopped_at TEXT NOT NULL,
        due_at TEXT,
        note TEXT,
        PRIMARY KEY (project, card_id)
      );
      CREATE INDEX card_recovery_due ON card_recovery(due_at);
    `,
  },
  {
    // Project lessons waiting for the next lessons pull request (FIX-64). `key` is the normalised text, so a lesson
    // waits only once per repository; `rejections` counts the pull requests with it that were refused.
    version: 13,
    sql: `
      CREATE TABLE lessons (
        project TEXT NOT NULL,
        repo TEXT NOT NULL,
        key TEXT NOT NULL,
        text TEXT NOT NULL,
        card_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        rejections INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (project, repo, key)
      );
    `,
  },
  {
    // The effort a session asked its model for (HEART-105); NULL when it set none or its runtime takes none.
    version: 14,
    sql: `ALTER TABLE llm_calls ADD COLUMN request_effort TEXT;`,
  },
  {
    // The migration of a project's cards off boros labels (FIX-48): one row per project and one per card, so a
    // restart continues it. `retry_at`: when a run that left failures is tried again (NULL: now).
    version: 15,
    sql: `
      CREATE TABLE card_migrations (
        project TEXT PRIMARY KEY,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        retry_at TEXT,
        rounds INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE card_migration_cards (
        project TEXT NOT NULL,
        card_id TEXT NOT NULL,
        state TEXT NOT NULL,
        error TEXT,
        PRIMARY KEY (project, card_id)
      );
    `,
  },
  {
    // Each merge and whether it needed conflict rework (FIX-87): the conflict-share feedback lowers the shared-file
    // limit when too many of the last merges did.
    version: 16,
    sql: `
      CREATE TABLE merge_outcomes (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        project TEXT NOT NULL,
        card_id TEXT NOT NULL,
        conflict INTEGER NOT NULL,
        merged_at TEXT NOT NULL
      );
      CREATE INDEX merge_outcomes_project ON merge_outcomes(project, seq);
    `,
  },
  {
    // Quota readings as a fraction 0..1 from every source (FIX-90). Claude's rate limit events were stored as given
    // (a fraction) and refusals and Codex as percentages: values above 1 were percentages. Each window also keeps
    // when it was read, its length and where the reading came from; older rows were read at the row's time.
    version: 17,
    sql: `
      ALTER TABLE usage RENAME COLUMN session_pct TO session_used;
      ALTER TABLE usage RENAME COLUMN weekly_pct TO weekly_used;
      UPDATE usage SET session_used = session_used / 100.0 WHERE session_used > 1;
      UPDATE usage SET weekly_used = weekly_used / 100.0 WHERE weekly_used > 1;
      ALTER TABLE usage ADD COLUMN session_at TEXT;
      ALTER TABLE usage ADD COLUMN session_minutes REAL;
      ALTER TABLE usage ADD COLUMN session_source TEXT;
      ALTER TABLE usage ADD COLUMN weekly_at TEXT;
      ALTER TABLE usage ADD COLUMN weekly_minutes REAL;
      ALTER TABLE usage ADD COLUMN weekly_source TEXT;
      UPDATE usage SET session_at = at WHERE session_used IS NOT NULL OR session_resets_at IS NOT NULL;
      UPDATE usage SET weekly_at = at WHERE weekly_used IS NOT NULL OR weekly_resets_at IS NOT NULL;
    `,
  },
  {
    // A card is its issue (ADR 0035, HEART-45): each old `AREA-N` id the heart has moved its stored keys from, and
    // the id they moved to.
    version: 18,
    sql: `CREATE TABLE card_aliases (project TEXT NOT NULL, alias TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY (project, alias));`,
  },
];

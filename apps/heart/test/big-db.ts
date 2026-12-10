/**
 * A database the size of a heart that has run for months (FIX-120), and a record of the statements run against it.
 * The sizes are an estimate on the generous side, not read from a real heart.
 */
import type { SQLInputValue } from "node:sqlite";
import type { Card, CardStatus } from "@boros/shared";
import type { Db } from "../src/db/database";

export const SIZES = {
  cards: 600,
  unfinished: 60,
  sessions: 4_000,
  /** Messages of each unfinished card's last fang session: long runs and their retries. */
  cardMessages: 2_000,
  otherMessages: 200_000,
  llmCalls: 150_000,
  runs: 4_000,
  usage: 20_000,
  notifications: 10_000,
  digestItems: 3_000,
  taps: 3_000,
};

const DAY = 86_400_000;
const SPAN = 120 * DAY;

/** Statuses of the unfinished cards: none can start, so a tick over them starts no work. */
const STUCK: CardStatus[] = ["blocked", "needs_decision", "backlog"];

export const cardId = (n: number) => `PERF-${n}`;

export function bigCard(n: number): Card {
  const unfinished = n < SIZES.unfinished;
  const status: CardStatus = unfinished ? (STUCK[n % STUCK.length] ?? "blocked") : "done";
  return {
    id: cardId(n),
    title: `Card ${n}`,
    project: "app",
    repo: "web",
    type: "feat",
    risk: "low",
    status,
    version: "v1",
    priorityCritical: false,
    skills: [],
    dependsOn: [],
    consumes: [],
    produces: [],
    references: [],
    writeScope: [`src/${n}/**`],
    tokenBudget: 300_000,
    acceptance: ["it works", "it keeps working"],
    createdAt: new Date(Date.now() - SPAN + n * 60_000).toISOString(),
  };
}

export function fillBigDatabase(db: Db, now = Date.now()): void {
  const at = (i: number, of: number) => new Date(now - SPAN + Math.floor((i / of) * SPAN)).toISOString();
  const insert = (table: string, columns: string[]) => {
    const statement = db.raw.prepare(
      `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
    );
    return (...values: SQLInputValue[]) => {
      statement.run(...values);
    };
  };
  db.tx(() => {
    const card = insert("cards", ["project", "id", "status", "risk", "json", "updated_at"]);
    for (let n = 0; n < SIZES.cards; n++) {
      const c = bigCard(n);
      card(c.project, c.id, c.status, c.risk, JSON.stringify(c), c.createdAt);
    }

    const session = insert("sessions", [
      "id",
      "project",
      "kind",
      "state",
      "title",
      "card_id",
      "runtime",
      "tier",
      "role",
      "started_at",
      "ended_at",
    ]);
    const kinds = ["fang", "chew", "head", "fang"];
    for (let i = 0; i < SIZES.sessions; i++) {
      // The first sessions are each unfinished card's fang, the newest of the card.
      const own = i < SIZES.unfinished;
      const kind = own ? "fang" : (kinds[i % kinds.length] ?? "fang");
      const started = own ? at(SIZES.sessions - 1, SIZES.sessions) : at(i, SIZES.sessions);
      session(
        `s${i}`,
        "app",
        kind,
        "ended",
        `session ${i}`,
        kind === "head" ? null : cardId(own ? i : SIZES.unfinished + (i % (SIZES.cards - SIZES.unfinished))),
        "fake",
        "standard",
        "fang",
        started,
        started,
      );
    }

    const message = insert("messages", ["id", "session_id", "role", "text", "at"]);
    const text = "The agent read a file and says what it found in it. ".repeat(12);
    const report = '```boros-report\n{"status":"blocked","summary":"stopped"}\n```';
    let m = 0;
    for (let s = 0; s < SIZES.unfinished; s++) {
      for (let i = 0; i < SIZES.cardMessages; i++) {
        const role = i % 3 === 0 ? "assistant" : "tool";
        message(`m${m++}`, `s${s}`, role, text, at(i, SIZES.cardMessages));
      }
      message(`m${m++}`, `s${s}`, "system", "error: the run stopped", at(SIZES.sessions, SIZES.sessions));
      message(`m${m++}`, `s${s}`, "assistant", report, at(SIZES.sessions, SIZES.sessions));
    }
    for (let i = 0; i < SIZES.otherMessages; i++) {
      const owner = SIZES.unfinished + (i % (SIZES.sessions - SIZES.unfinished));
      message(`m${m++}`, `s${owner}`, "assistant", text, at(i, SIZES.otherMessages));
    }

    const call = insert("llm_calls", [
      "semconv_version",
      "at",
      "provider",
      "runtime",
      "request_model",
      "response_model",
      "input_tokens",
      "output_tokens",
      "cache_read_input_tokens",
      "cache_creation_input_tokens",
      "cache_creation_1h_input_tokens",
      "web_search_requests",
      "project",
      "card_id",
      "card_type",
      "session_id",
      "phase",
      "attempt",
      "outcome",
      "source",
      "cost_usd",
      "price_table_version",
    ]);
    const phases = ["implement", "review", "fix", "judge"];
    for (let i = 0; i < SIZES.llmCalls; i++) {
      const n = i % SIZES.cards;
      call(
        "1",
        at(i, SIZES.llmCalls),
        "fake",
        "fake",
        "model",
        "model",
        1_000,
        100,
        500,
        100,
        0,
        0,
        "app",
        cardId(n),
        "feat",
        `s${i % SIZES.sessions}`,
        phases[i % phases.length] ?? "implement",
        1 + (i % 2),
        "ok",
        "call",
        0.01,
        "1",
      );
    }

    const run = insert("runs", [
      "id",
      "session_id",
      "project",
      "card_id",
      "runtime",
      "model",
      "cost_usd",
      "input_tokens",
      "output_tokens",
      "duration_ms",
      "started_at",
      "ended_at",
    ]);
    for (let i = 0; i < SIZES.runs; i++)
      run(
        `r${i}`,
        `s${i % SIZES.sessions}`,
        "app",
        cardId(i % SIZES.cards),
        "fake",
        "model",
        0.5,
        1_000,
        100,
        120_000,
        at(i, SIZES.runs),
        at(i, SIZES.runs),
      );

    const usage = insert("usage", [
      "at",
      "runtime",
      "session_used",
      "session_resets_at",
      "weekly_used",
      "weekly_resets_at",
      "source",
    ]);
    for (let i = 0; i < SIZES.usage; i++) {
      const when = at(i, SIZES.usage);
      usage(when, "fake", 0.1, when, 0.1, when, "runtime");
    }

    const notification = insert("notifications", [
      "id",
      "event",
      "level",
      "period",
      "title",
      "body",
      "url",
      "pushed",
      "at",
    ]);
    for (let i = 0; i < SIZES.notifications; i++)
      notification(
        `n${i}`,
        i % 5 === 0 ? "card.review_changes" : "card.merged",
        "passive",
        "work",
        `${cardId(i % SIZES.cards)}: something happened`,
        "body",
        "/p/app",
        0,
        at(i, SIZES.notifications),
      );

    const item = insert("digest_items", [
      "project",
      "kind",
      "ref",
      "card_id",
      "title",
      "detail",
      "created_at",
      "acknowledged_at",
      "resolved",
    ]);
    for (let i = 0; i < SIZES.digestItems; i++) {
      const when = at(i, SIZES.digestItems);
      const ref = i < SIZES.cards ? cardId(i) : `other-${i}`;
      item("app", i < SIZES.cards ? "merged" : "action", ref, ref, "title", "detail", when, when, 1);
    }

    for (let i = 0; i < SIZES.taps; i++)
      db.kvSet(`flow.tap:app/${cardId(i % SIZES.cards)}/${at(i, SIZES.taps)}/approval`, "approval");
  });
}

export interface Statement {
  sql: string;
  count: number;
  ms: number;
  plan: string;
}

/** Counts every statement run through `db` from now on; `report` returns them, the slowest first. */
export function recordStatements(db: Db): {
  reset: () => void;
  total: () => number;
  report: () => Statement[];
} {
  const seen = new Map<string, { count: number; ms: number; params: SQLInputValue[] }>();
  const timed = <T>(sql: string, params: SQLInputValue[], run: () => T): T => {
    const start = performance.now();
    try {
      return run();
    } finally {
      const s = seen.get(sql) ?? { count: 0, ms: 0, params };
      s.count++;
      s.ms += performance.now() - start;
      seen.set(sql, s);
    }
  };
  const all = db.all.bind(db);
  const get = db.get.bind(db);
  const run = db.run.bind(db);
  db.all = <T>(sql: string, ...params: SQLInputValue[]) => timed(sql, params, () => all<T>(sql, ...params));
  db.get = <T>(sql: string, ...params: SQLInputValue[]) => timed(sql, params, () => get<T>(sql, ...params));
  db.run = (sql: string, ...params: SQLInputValue[]) => timed(sql, params, () => run(sql, ...params));
  return {
    reset: () => seen.clear(),
    total: () => [...seen.values()].reduce((a, s) => a + s.count, 0),
    report: () =>
      [...seen]
        .map(([sql, s]) => ({
          sql: sql.replace(/\s+/g, " ").trim(),
          count: s.count,
          ms: Math.round(s.ms * 10) / 10,
          plan: queryPlan(db, sql, s.params),
        }))
        .sort((a, b) => b.ms - a.ms),
  };
}

export function queryPlan(db: Db, sql: string, params: SQLInputValue[] = []): string {
  return db.raw
    .prepare(`EXPLAIN QUERY PLAN ${sql}`)
    .all(...params)
    .map((r) => String(r.detail))
    .join(" | ");
}

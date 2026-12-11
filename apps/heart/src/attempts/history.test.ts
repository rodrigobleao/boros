import { CardHistory, type CardStatus, type SessionKind } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { Db } from "../db/database";
import { EventLog } from "../events/log";
import { STOPPED } from "../pipeline/runner/support";
import { cardHistory } from "./history";

const opened: Db[] = [];
afterEach(() => {
  for (const db of opened.splice(0)) db.close();
});

/** A time on one day, from its minute. */
const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();

function setup() {
  const db = new Db(":memory:");
  opened.push(db);
  const clock = { minute: 0 };
  const log = new EventLog(db, { now: () => new Date(at(clock.minute)) });
  let messages = 0;
  const session = (id: string, from: number, to: number | null, kind: SessionKind = "fang", card = "APP-1") =>
    db.run(
      `INSERT INTO sessions (id, project, kind, state, title, card_id, runtime, tier, role, started_at, ended_at)
       VALUES (?, 'app', ?, ?, 'a card', ?, 'fake', 'standard', ?, ?, ?)`,
      id,
      kind,
      to === null ? "running" : "ended",
      card,
      kind,
      at(from),
      to === null ? null : at(to),
    );
  const say = (sessionId: string, minute: number, text: string) =>
    db.run(
      "INSERT INTO messages (id, session_id, role, text, at) VALUES (?, ?, 'system', ?, ?)",
      `m${++messages}`,
      sessionId,
      text,
      at(minute),
    );
  const move = (minute: number, from: CardStatus, to: CardStatus) => {
    clock.minute = minute;
    log.append({
      kind: "card.status_changed",
      project: "app",
      card: "APP-1",
      actor: "heart",
      data: { from, to },
    });
  };
  const card = (status: CardStatus) =>
    db.run(
      "INSERT INTO cards (project, id, status, risk, json, updated_at) VALUES ('app', 'APP-1', ?, 'low', '{}', ?)",
      status,
      at(0),
    );
  const history = () => cardHistory(db, "app", "APP-1");
  return { db, session, say, move, card, history };
}

describe("a card that ran before attempts were recorded", () => {
  it("shows each earlier fang session as a past attempt, newest first, with dates, outcome and reason", () => {
    const t = setup();
    t.card("done");
    t.session("first", 1, 5);
    t.say("first", 4, `${STOPPED}an older reason`);
    t.say("first", 5, `${STOPPED}the checks failed`);
    t.session("second", 10, 20);
    t.session("third", 30, 40);
    t.session("review", 41, 42, "chew");

    expect(t.history().attempts).toEqual([
      { startedAt: at(30), endedAt: at(40), outcome: "done", reason: null, sessions: ["third"] },
      { startedAt: at(10), endedAt: at(20), outcome: "ended", reason: null, sessions: ["second"] },
      {
        startedAt: at(1),
        endedAt: at(5),
        outcome: "blocked",
        reason: "the checks failed",
        sessions: ["first"],
      },
    ]);
  });

  it("takes the outcome from the first status event recorded after the session", () => {
    const t = setup();
    t.card("ready");
    t.session("early", 1, 8);
    t.move(7, "in_progress", "blocked");
    t.move(9, "blocked", "ready");

    expect(t.history().attempts).toEqual([
      { startedAt: at(1), endedAt: at(7), outcome: "blocked", reason: null, sessions: ["early"] },
    ]);
  });
});

describe("a card that ran with its status changes recorded", () => {
  it("counts one attempt from start to stop, whatever happened in between", () => {
    const t = setup();
    t.card("done");
    t.move(1, "ready", "in_progress");
    t.session("fang", 2, 6);
    t.move(3, "in_progress", "review");
    t.move(4, "review", "in_progress");
    t.session("rescue", 5, 6);
    t.move(6, "in_progress", "blocked");
    // The reason is told after the status moved.
    t.say("fang", 7, `${STOPPED}the review still requests changes`);
    t.move(10, "blocked", "ready");
    t.move(11, "ready", "in_progress");
    t.session("retry", 12, 15);
    t.move(15, "in_progress", "done");

    expect(t.history().attempts).toEqual([
      { startedAt: at(11), endedAt: at(15), outcome: "done", reason: null, sessions: ["retry"] },
      {
        startedAt: at(1),
        endedAt: at(6),
        outcome: "blocked",
        reason: "the review still requests changes",
        sessions: ["fang", "rescue"],
      },
    ]);
  });

  it("shows an unfinished attempt as running", () => {
    const t = setup();
    t.card("needs_decision");
    t.move(1, "ready", "in_progress");
    t.session("fang", 2, null);
    t.move(3, "in_progress", "needs_decision");

    expect(t.history().attempts).toEqual([
      { startedAt: at(1), endedAt: null, outcome: "running", reason: null, sessions: ["fang"] },
    ]);
  });

  it("shows an attempt dropped back to Ready as returned", () => {
    const t = setup();
    t.card("ready");
    t.move(1, "ready", "in_progress");
    t.move(4, "in_progress", "ready");

    expect(t.history().attempts.map((a) => a.outcome)).toEqual(["returned"]);
  });

  it("ends an attempt whose stop was never recorded when the next one starts", () => {
    const t = setup();
    t.card("in_progress");
    t.move(1, "ready", "in_progress");
    t.move(9, "ready", "in_progress");

    expect(t.history().attempts.map((a) => [a.startedAt, a.endedAt, a.outcome])).toEqual([
      [at(9), null, "running"],
      [at(1), at(9), "ended"],
    ]);
  });

  it("takes the card's status when the last stop was never recorded", () => {
    const t = setup();
    t.card("cancelled");
    t.move(1, "ready", "in_progress");
    t.session("fang", 2, 5);

    expect(t.history().attempts).toEqual([
      { startedAt: at(1), endedAt: at(5), outcome: "cancelled", reason: null, sessions: ["fang"] },
    ]);
  });
});

describe("a card's history", () => {
  it("masks secrets in the reasons", () => {
    const t = setup();
    t.session("fang", 1, 2);
    t.say("fang", 2, `${STOPPED}push refused for ghp_${"a".repeat(36)}`);

    expect(t.history().attempts[0]?.reason).toBe("push refused for [REDACTED GITHUB TOKEN]");
  });

  it.each(["fang", "chew"] as const)("reports a card with a %s session as run", (kind) => {
    const t = setup();
    t.session("s", 1, 2, kind);

    expect(t.history().hasRun).toBe(true);
  });

  it("reports a card that never ran as not run, whatever other sessions and cards did", () => {
    const t = setup();
    t.session("interview", 1, 2, "research");
    t.session("other", 1, 2, "fang", "APP-2");

    expect(t.history()).toEqual({ project: "app", card: "APP-1", hasRun: false, attempts: [] });
  });

  it("keeps the attempts recorded under the old id of a card that is now an issue", () => {
    const t = setup();
    t.db.run("INSERT INTO card_aliases (project, alias, id) VALUES ('app', 'APP-1', 'app#12')");
    // The sessions moved to the new id; the event log still names the old one.
    t.session("fang", 2, 5, "fang", "app#12");
    t.move(1, "ready", "in_progress");
    t.move(6, "in_progress", "done");

    expect(cardHistory(t.db, "app", "app#12")).toEqual({
      project: "app",
      card: "app#12",
      hasRun: true,
      attempts: [{ startedAt: at(1), endedAt: at(6), outcome: "done", reason: null, sessions: ["fang"] }],
    });
  });

  it("is read without a new table", () => {
    const t = setup();
    const tables = () => t.db.all("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name");
    const before = tables();
    t.history();

    expect(tables()).toEqual(before);
  });

  it("refuses attempts that are not newest first", () => {
    const attempt = (minute: number) => ({
      startedAt: at(minute),
      endedAt: null,
      outcome: "ended",
      reason: null,
      sessions: [],
    });
    const history = { project: "app", card: "APP-1", hasRun: true };

    expect(CardHistory.safeParse({ ...history, attempts: [attempt(2), attempt(1)] }).success).toBe(true);
    expect(CardHistory.safeParse({ ...history, attempts: [attempt(1), attempt(2)] }).success).toBe(false);
  });
});

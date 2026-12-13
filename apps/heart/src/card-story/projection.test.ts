import { join } from "node:path";
import { type CardStatus, CardStory } from "@boros/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tempDir } from "../../test/temp";
import { Db } from "../db/database";
import { EventConsumers } from "../events/consumers";
import { EventLog } from "../events/log";
import { CardStops } from "../pipeline/card-stops";
import { CARD_STORY_CONSUMER, watchCardStories } from "./projection";

const running: Array<{ db: Db; consumers: EventConsumers }> = [];
afterEach(() => {
  for (const { db, consumers } of running.splice(0)) {
    consumers.stop();
    db.close();
  }
});

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();

/** One process of the heart on the database `file`: calling it again after stop is a restart. */
function boot(file: string) {
  const db = new Db(file);
  const clock = { minute: 0 };
  const log = new EventLog(db, { now: () => new Date(at(clock.minute)) });
  const consumers = new EventConsumers({ db, log, report: vi.fn(), retryMs: 1, maxRetryMs: 5 });
  running.push({ db, consumers });
  const move = (minute: number, from: CardStatus | null, to: CardStatus) => {
    clock.minute = minute;
    log.append({
      kind: "card.status_changed",
      project: "app",
      card: "APP-1",
      actor: "heart",
      data: { from, to },
    });
  };
  return { db, log, consumers, move, clock };
}

function seed(t: ReturnType<typeof boot>) {
  t.move(1, null, "ready");
  t.move(2, "ready", "in_progress");
  t.move(5, "in_progress", "blocked");
  t.db.run(
    `INSERT INTO card_stops (project, card_id, cause, reason, attempt, stopped_at, plan, due_at)
     VALUES ('app', 'APP-1', 'crash', 'the fang crashed on a very long reason that is kept whole', 1, ?, 'retry', ?)`,
    at(5),
    at(15),
  );
  new CardStops(t.db, () => new Date(at(20))).end("app", "APP-1", "done");
  t.db.run(
    `INSERT INTO review_findings (project, card, pr, id, state, file, line, summary, rule, evidence, why, opened_round, updated_round)
     VALUES ('app', 'APP-1', 7, 1, 'resolved', 'a.ts', '3', 'a bug', 'r1', 'the proof', NULL, 1, 2)`,
  );
  t.move(30, "blocked", "done");
  t.log.append({
    kind: "card.merged",
    project: "app",
    card: "APP-1",
    actor: "heart",
    data: { pr: 7 },
  });
  t.db.run(
    `INSERT INTO merge_outcomes (project, card_id, conflict, merged_at, conflict_files, runs, rebases)
     VALUES ('app', 'APP-1', 1, ?, '["a.ts"]', 2, 1)`,
    at(31),
  );
  t.db.kvSet("finding-of:app/APP-2", "APP-1");
  t.db.run(
    `INSERT INTO sweep_items (project, card_id, title, path, detail, kind, decided_by, reason, created_at)
     VALUES ('app', 'APP-1', 'drop a flag', 'docs/a.md', 'd', 'docs', 'rule', 'small', ?)`,
    at(6),
  );
  // One more event of the card, so the projection reads everything above.
  t.move(32, "done", "done");
}

describe("the card story projection (ADR 0088)", () => {
  it("projects a card's attempts, phases, stops, findings, merge and follow-ups, validated by the schema", async () => {
    const dir = tempDir("story");
    const t = boot(join(dir, "state.db"));
    const stories = watchCardStories(t.consumers, t.db);
    seed(t);
    await t.consumers.idle();

    const story = CardStory.parse(stories.read("app", "APP-1"));
    expect(story.statusChanges.map((c) => c.to)).toEqual(["ready", "in_progress", "blocked", "done", "done"]);
    expect(story.attempts).toHaveLength(1);
    expect(story.phases.length).toBeGreaterThan(0);
    expect(story.stops).toMatchObject([
      { cause: "crash", reason: expect.stringContaining("kept whole"), plan: "retry", ended: "done" },
    ]);
    expect(story.reviewFindings).toMatchObject([{ pr: 7, state: "resolved", evidence: "the proof" }]);
    expect(story.merge).toEqual({
      pr: 7,
      mergedAt: at(31),
      conflict: true,
      conflictFiles: ["a.ts"],
      runs: 2,
      rebases: 1,
    });
    expect(story.followUps).toEqual([
      { kind: "card", ref: "APP-2", title: null, status: null },
      { kind: "sweep", ref: "1", title: "drop a flag", status: "open" },
    ]);
  });

  it("survives a restart through its consumer cursor", async () => {
    const dir = tempDir("story");
    const file = join(dir, "state.db");
    const first = boot(file);
    watchCardStories(first.consumers, first.db);
    seed(first);
    await first.consumers.idle();
    const cursor = first.consumers.cursor(CARD_STORY_CONSUMER);
    expect(cursor).toBeGreaterThan(0);
    first.consumers.stop();
    first.db.close();
    running.length = 0;

    const second = boot(file);
    const stories = watchCardStories(second.consumers, second.db);
    await second.consumers.idle();
    expect(second.consumers.cursor(CARD_STORY_CONSUMER)).toBe(cursor);
    expect(stories.read("app", "APP-1")?.seq).toBe(cursor);

    second.move(40, "done", "done");
    await second.consumers.idle();
    expect(stories.read("app", "APP-1")?.seq).toBe(cursor + 1);
  });

  it("rebuilds from the log into the same story", async () => {
    const t = boot(":memory:");
    const stories = watchCardStories(t.consumers, t.db);
    seed(t);
    await t.consumers.idle();
    const before = stories.read("app", "APP-1");
    expect(before).not.toBeNull();

    t.db.run("DELETE FROM kv WHERE key LIKE 'card-story:%'");
    expect(stories.read("app", "APP-1")).toBeNull();
    stories.rebuild(t.consumers);
    await t.consumers.idle();
    expect(stories.read("app", "APP-1")).toEqual(before);
  });

  it("measures an open phase to the time of the reading and shows a follow-up's current status", async () => {
    const t = boot(":memory:");
    const stories = watchCardStories(t.consumers, t.db);
    t.move(1, null, "ready");
    t.move(2, "ready", "in_progress");
    t.db.kvSet("finding-of:app/APP-2", "APP-1");
    await t.consumers.idle();

    const open = (now: Date) => stories.read("app", "APP-1", now)?.phases.find((p) => p.end === null);
    expect(open(new Date(at(12)))?.durationMs).toBe(10 * 60_000);
    expect(open(new Date(at(22)))?.durationMs).toBe(20 * 60_000);

    expect(stories.read("app", "APP-1")?.followUps).toMatchObject([{ ref: "APP-2", status: null }]);
    t.db.run(
      "INSERT INTO cards (project, id, status, risk, json, updated_at) VALUES ('app', 'APP-2', 'done', 'low', '{\"title\":\"t\"}', ?)",
      at(50),
    );
    expect(stories.read("app", "APP-1")?.followUps).toMatchObject([
      { ref: "APP-2", status: "done", title: "t" },
    ]);
  });
});

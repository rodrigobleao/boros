import { Card, type CardStatus, EVENT_DATA } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, setup as heartSetup, newCard, report, stopHeart } from "../../test/heart-setup";
import { Db } from "../db/database";
import { EventLog } from "../events/log";
import { CardPhases, recordStatusChange } from "./record";

const opened: Db[] = [];
afterEach(() => {
  void stopHeart();
  for (const db of opened.splice(0)) db.close();
});

function setup() {
  const db = new Db(":memory:");
  opened.push(db);
  const clock = { minute: 0 };
  const events = new EventLog(db, { now: () => new Date(Date.UTC(2026, 0, 1, 0, clock.minute)) });
  const errors: unknown[] = [];
  const phases = new CardPhases(
    db,
    events,
    () => 2,
    (e) => errors.push(e),
  );
  const status = () =>
    db
      .all<{ at: string; data: string }>(
        "SELECT at, data FROM events WHERE kind = 'card.status_changed' ORDER BY seq",
      )
      .map((r) => ({ at: r.at, ...EVENT_DATA["card.status_changed"].parse(JSON.parse(r.data)) }));
  const phaseEvents = () =>
    db
      .all<{ at: string; actor: string; data: string }>(
        "SELECT at, actor, data FROM events WHERE kind = 'card.phase_changed' ORDER BY seq",
      )
      .map((r) => ({
        at: r.at,
        actor: r.actor,
        ...EVENT_DATA["card.phase_changed"].parse(JSON.parse(r.data)),
      }));
  return { db, clock, events, phases, status, phaseEvents, errors };
}

const move = (t: ReturnType<typeof setup>, minute: number, was: CardStatus | null, now: CardStatus) => {
  t.clock.minute = minute;
  return recordStatusChange(t.events, "app", "APP-1", was, now);
};

describe("status intervals", () => {
  it("ends the open interval and starts the next at the same time when the status changes", () => {
    const t = setup();
    expect(move(t, 5, "ready", "in_progress")).toBe(true);
    expect(move(t, 9, "in_progress", "review")).toBe(true);
    expect(t.status()).toEqual([
      { at: "2026-01-01T00:05:00.000Z", from: "ready", to: "in_progress" },
      { at: "2026-01-01T00:09:00.000Z", from: "in_progress", to: "review" },
    ]);
  });

  it("records nothing when the status is the same, unknown before, or already logged", () => {
    const t = setup();
    expect(move(t, 1, "ready", "ready")).toBe(false);
    expect(move(t, 2, null, "ready")).toBe(false);
    expect(move(t, 3, "ready", "blocked")).toBe(true);
    expect(move(t, 4, "ready", "blocked")).toBe(false);
    expect(t.status()).toHaveLength(1);
  });
});

describe("runner phases", () => {
  it("records a phase with its session, runtime, model and attempt, started and ended", () => {
    const t = setup();
    t.clock.minute = 1;
    const end = t.phases.open("app", "APP-1", "fang", { session: "s1", runtime: "claude", model: "opus" });
    t.clock.minute = 6;
    end();
    end();
    const base = { phase: "fang", attempt: 2, session: "s1", runtime: "claude", model: "opus" };
    expect(t.phaseEvents()).toEqual([
      { at: "2026-01-01T00:01:00.000Z", actor: "fang", state: "started", ...base },
      { at: "2026-01-01T00:06:00.000Z", actor: "fang", state: "ended", ...base },
    ]);
  });

  it("ends a tracked phase when it throws", async () => {
    const t = setup();
    await expect(
      t.phases.track("app", "APP-1", "review", {}, () => Promise.reject(new Error("boom"))),
    ).rejects.toThrow("boom");
    expect(t.phaseEvents().map((e) => `${e.phase}:${e.state}`)).toEqual(["review:started", "review:ended"]);
  });

  it("records a quota pause as its own interval, apart from the working one around it", () => {
    const t = setup();
    t.clock.minute = 0;
    t.phases.open("app", "APP-1", "fang", { session: "s1" });
    t.clock.minute = 10;
    const resume = t.phases.pause("app", "APP-1");
    const endPause = t.phases.open("app", "APP-1", "quota", { session: "s1" });
    t.clock.minute = 40;
    endPause();
    resume();
    const log = t.phaseEvents().map((e) => `${e.at.slice(14, 16)} ${e.phase} ${e.state}`);
    expect(log).toEqual([
      "00 fang started",
      "10 fang ended",
      "10 quota started",
      "40 quota ended",
      "40 fang started",
    ]);
  });

  it("ends the phases a run left open, such as a quota park, when the next run starts", () => {
    const t = setup();
    t.phases.open("app", "APP-1", "quota", { session: "s1", model: "opus" });
    t.clock.minute = 90;
    expect(t.phases.closeOpen("app", "APP-1")).toBe(1);
    expect(t.phases.closeOpen("app", "APP-1")).toBe(0);
    const last = t.phaseEvents().at(-1);
    expect(last).toMatchObject({
      phase: "quota",
      state: "ended",
      model: "opus",
      at: "2026-01-01T01:30:00.000Z",
    });
  });

  it("keeps an interval open across a restart and closes it on the next recorded event", () => {
    const t = setup();
    t.clock.minute = 5;
    expect(move(t, 5, "ready", "in_progress")).toBe(true);
    t.phases.open("app", "APP-1", "fang", { session: "s1", model: "opus" });
    // A restart: a new recorder over the same log has no memory of what was open.
    const restarted = new CardPhases(
      t.db,
      t.events,
      () => 2,
      (e) => t.errors.push(e),
    );
    t.clock.minute = 30;
    expect(restarted.closeOpen("app", "APP-1")).toBe(1);
    expect(move(t, 30, "in_progress", "review")).toBe(true);
    expect(t.phaseEvents().map((e) => `${e.at.slice(14, 16)} ${e.phase} ${e.state}`)).toEqual([
      "05 fang started",
      "30 fang ended",
    ]);
    expect(t.phaseEvents().at(-1)).toMatchObject({ session: "s1", model: "opus", attempt: 2 });
    expect(t.status().map((e) => `${e.from}>${e.to}`)).toEqual(["ready>in_progress", "in_progress>review"]);
  });

  it("never throws when the log refuses an event", () => {
    const t = setup();
    t.phases.open("app", "not a card", "ci");
    expect(t.errors).toHaveLength(1);
  });
});

describe("status intervals through the card cache", () => {
  it("records a move made on GitHub once, with the status it left and the one it reached", async () => {
    let now = new Date("2026-12-08T10:00:00Z");
    const env = heartSetup(
      { respond: (opts) => (opts.level === "investigator" ? approve : report("done")) },
      undefined,
      { now: () => now },
    );
    env.settings.update({ github: { reconcileSeconds: 60 } });
    const project = env.heart.projects.get("app");
    const card = Card.parse({
      ...newCard("APP-1"),
      project: "app",
      status: "ready",
      createdAt: "2026-12-08T00:00:00Z",
    });
    await env.backend.createCard(project, card);
    await env.heart.cards(project);

    await env.backend.setStatus(project, card, "blocked");
    now = new Date(now.getTime() + 61_000);
    await env.heart.cards(project);
    await env.heart.cards(project);

    const rows = env.heart.d.db
      .all<{ at: string; data: string }>(
        "SELECT at, data FROM events WHERE card = 'APP-1' AND kind = 'card.status_changed' ORDER BY seq",
      )
      .map((r) => ({ at: r.at, ...EVENT_DATA["card.status_changed"].parse(JSON.parse(r.data)) }));
    expect(rows).toEqual([{ at: now.toISOString(), from: "ready", to: "blocked" }]);
  });
});

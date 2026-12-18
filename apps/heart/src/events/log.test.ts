import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { NewEvent } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { Archive } from "../archive/archive";
import { Db } from "../db/database";
import { EventLog, type EventLogOptions } from "./log";

const DAY_MS = 24 * 60 * 60 * 1000;
const T0 = new Date("2026-01-01T00:00:00.000Z");

const opened: Db[] = [];
afterEach(() => {
  for (const db of opened.splice(0)) db.close();
});

function setup(options: EventLogOptions = {}) {
  const db = new Db(":memory:");
  opened.push(db);
  const clock = { at: T0 };
  const log = new EventLog(db, { now: () => clock.at, ...options });
  const later = (days: number) => {
    clock.at = new Date(T0.getTime() + days * DAY_MS);
  };
  const count = () => log.after(0, 100).length;
  return { db, log, later, count };
}

const system: NewEvent = {
  kind: "heart.started",
  project: "",
  card: null,
  actor: "heart",
  data: { version: "v0.4.0" },
};
const ofCard: NewEvent = {
  kind: "card.status_changed",
  project: "app",
  card: "FEAT-1",
  actor: "fang",
  data: { from: "ready", to: "in_progress" },
};

describe("appending an event", () => {
  it("stores it with a growing seq and the time", () => {
    const { log } = setup();
    log.append(system);
    log.append(ofCard);
    expect(log.after(0, 10).map((s) => s.event)).toEqual([
      { ...system, seq: 1, at: T0.toISOString() },
      { ...ofCard, seq: 2, at: T0.toISOString() },
    ]);
  });

  it.each([
    ["an invalid payload", { ...ofCard, data: { from: "ready", to: "running" } }, /event data/],
    ["an unknown field in the data", { ...system, data: { version: "v1", token: "x" } }, /event data/],
    ["the data of another kind", { ...system, data: { pr: 1 } }, /event data/],
    ["an unknown kind", { ...system, kind: "card.exploded" }, /unknown event kind/],
    ["an unknown actor", { ...system, actor: "intruder" }, /invalid heart\.started event/],
    ["a card event without its card", { ...ofCard, card: null }, /names no card/],
  ])("rejects %s and stores nothing", (_what, event, why) => {
    const { log, count } = setup();
    expect(() => log.append(event as NewEvent)).toThrow(why);
    expect(count()).toBe(0);
  });

  it("rolls back with the transaction of the change it records", () => {
    const { db, log, count } = setup();
    expect(() =>
      db.tx(() => {
        log.append(system);
        throw new Error("the change failed");
      }),
    ).toThrow("the change failed");
    expect(count()).toBe(0);
  });

  it("reads a row written by a newer release as unreadable, keeping its seq", () => {
    const { db, log } = setup();
    db.run(
      "INSERT INTO events(at, project, card, kind, actor, data) VALUES ('2026', 'app', NULL, 'new.kind', 'heart', '{}')",
    );
    expect(log.after(0, 10)).toEqual([{ seq: 1, event: null }]);
  });
});

describe("retention", () => {
  it("never updates an event", () => {
    const { db, log } = setup();
    log.append(system);
    expect(() => db.run("UPDATE events SET actor = 'user'")).toThrow("append-only");
  });

  it("never deletes a card's event", () => {
    const { db, log } = setup();
    log.append(ofCard);
    expect(() => db.run("DELETE FROM events")).toThrow("kept with the card");
  });

  it("keeps card events however old they are", () => {
    const { log, later, count } = setup();
    log.append(ofCard);
    later(1000);
    expect(log.prune()).toBe(0);
    expect(count()).toBe(1);
  });

  it("keeps a system event for 90 days by default", () => {
    const { log, later, count } = setup();
    log.append(system);
    later(90);
    expect(log.prune()).toBe(0);
    expect(count()).toBe(1);
  });

  it("prunes a system event older than 90 days by default", () => {
    const { log, later, count } = setup();
    log.append(system);
    later(91);
    expect(log.prune()).toBe(1);
    expect(count()).toBe(0);
  });

  it("prunes system events at the configured age", () => {
    const { log, later } = setup({ systemRetentionDays: 7 });
    log.append(system);
    later(8);
    expect(log.prune()).toBe(1);
  });

  it("reads the retention age at prune time, so a changed setting applies without a restart", () => {
    let days = 90;
    const { log, later, count } = setup({ systemRetentionDays: () => days });
    log.append(system);
    later(8);
    expect(log.prune()).toBe(0);
    days = 7;
    expect(log.prune()).toBe(1);
    expect(count()).toBe(0);
  });

  it("rejects a retention age under one day at prune time", () => {
    const { log } = setup({ systemRetentionDays: () => 0 });
    expect(() => log.prune()).toThrow();
  });

  it("never reuses the seq of a pruned event", () => {
    const { log, later } = setup();
    log.append(system);
    later(91);
    log.prune();
    expect(log.append(system).seq).toBe(2);
  });
});

describe("archiving pruned system events (HEART-162)", () => {
  function archived(enabled = true) {
    const dir = join(tempDir("event-archive"), "archive");
    const reported: Error[] = [];
    const archive = new Archive({ dir, enabled: () => enabled, report: (e) => reported.push(e) });
    return { dir, archive, reported };
  }

  it("appends system events past the retention to the archive before deleting them", async () => {
    const { archive } = archived();
    const { log, later, count } = setup({ archive });
    const stored = log.append(system);
    log.append(ofCard);
    later(91);
    expect(log.prune()).toBe(1);
    expect(count()).toBe(1);
    const events = await archive.events("2026-01-01T00:00:00.000Z", "2026-01-31T23:59:59.999Z");
    expect(events).toEqual([
      expect.objectContaining({ seq: stored.seq, at: stored.at, kind: "heart.started", data: stored.data }),
    ]);
  });

  it("deletes without archiving when the archive is off", async () => {
    const { archive } = archived(false);
    const { log, later, count } = setup({ archive });
    log.append(system);
    later(91);
    expect(log.prune()).toBe(1);
    expect(count()).toBe(0);
    expect(await archive.events("2026-01-01T00:00:00.000Z", "2026-12-31T00:00:00.000Z")).toEqual([]);
  });

  it("deletes nothing when archiving fails, and reports it once", () => {
    const { dir, archive, reported } = archived();
    writeFileSync(dir, "not a folder");
    const { log, later, count } = setup({ archive });
    log.append(system);
    later(91);
    expect(log.prune()).toBe(0);
    expect(log.prune()).toBe(0);
    expect(count()).toBe(1);
    expect(reported).toHaveLength(1);
  });
});

import { Card, type Project } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { newCard } from "../../test/heart-setup";
import { Db } from "../db/database";
import { DbStepJournal } from "../supervision/journal";
import { CARD_STALL_MINUTES, CardStallWatch, type CardWait } from "./stall";

const MINUTE = 60_000;
const project = { slug: "app" } as Project;

function setup(status: Card["status"] = "in_progress") {
  const db = new Db(":memory:");
  let now = Date.parse("2026-12-10T10:00:00Z");
  let card = Card.parse({ ...newCard("APP-1"), project: "app", createdAt: "2026-12-10T00:00:00Z", status });
  let marker = "m0";
  let wait: CardWait | null = null;
  const acted: string[] = [];
  const watch = new CardStallWatch({
    db,
    now: () => new Date(now),
    progress: () => marker,
    waiting: () => wait,
    nudge: () => acted.push("nudge"),
    killAndResume: () => acted.push("kill-and-resume"),
    escalate: () => acted.push("escalate"),
  });
  return {
    db,
    acted,
    watch,
    later: (minutes: number) => {
      now += minutes * MINUTE;
      return watch.check(project, [card]);
    },
    progress: (m: string) => {
      marker = m;
    },
    wait: (w: CardWait | null) => {
      wait = w;
    },
    status: (s: Card["status"]) => {
      card = { ...card, status: s };
    },
    journal: () => {
      const attempt = watch.attemptOf("app", "APP-1");
      return attempt ? new DbStepJournal(db).steps(attempt).map((s) => s.step) : [];
    },
  };
}

describe("card stall watch (FIX-189)", () => {
  for (const status of ["in_progress", "review", "merging"] as const)
    it(`nudges a card ${status} with no progress event for 30 minutes`, () => {
      const t = setup(status);
      t.later(0);
      expect(t.later(CARD_STALL_MINUTES - 1)).toEqual([]);
      expect(t.later(1).map((s) => s.step)).toEqual(["nudge"]);
      expect(t.journal()).toEqual(["nudge"]);
    });

  it("climbs from a nudge to kill-and-resume to escalate while the card shows no progress", () => {
    const t = setup();
    t.later(0);
    t.later(CARD_STALL_MINUTES);
    t.later(CARD_STALL_MINUTES);
    t.later(CARD_STALL_MINUTES);
    expect(t.acted).toEqual(["nudge", "kill-and-resume", "escalate"]);
    expect(t.journal()).toEqual(["nudge", "kill-and-resume", "escalate"]);
    // Nothing follows an escalation: the autopilot's ladder owns the card now.
    t.later(CARD_STALL_MINUTES);
    expect(t.acted).toHaveLength(3);
  });

  it("starts the stall clock again at every progress event", () => {
    const t = setup();
    t.later(0);
    t.later(CARD_STALL_MINUTES - 1);
    t.progress("m1");
    t.later(1);
    expect(t.later(CARD_STALL_MINUTES - 2)).toEqual([]);
    expect(t.acted).toEqual([]);
  });

  it("starts over at a nudge when the card progressed after a kill-and-resume", () => {
    const t = setup();
    t.later(0);
    t.later(CARD_STALL_MINUTES);
    t.later(CARD_STALL_MINUTES);
    t.progress("resumed");
    t.later(1);
    t.later(CARD_STALL_MINUTES);
    expect(t.acted).toEqual(["nudge", "kill-and-resume", "nudge"]);
  });

  it("never stalls a card waiting for quota, the network or the user", () => {
    const t = setup();
    t.later(0);
    for (const w of ["quota", "network", "user"] as const) {
      t.wait(w);
      t.later(5 * CARD_STALL_MINUTES);
    }
    expect(t.acted).toEqual([]);
  });

  it("never stalls a card whose progress another watcher owns (a fang turn, the merge queue)", () => {
    const t = setup();
    t.later(0);
    t.wait("owned");
    for (let i = 0; i < 6; i++) t.later(CARD_STALL_MINUTES - 1);
    expect(t.acted).toEqual([]);
  });

  it("ignores cards in other statuses and starts a new attempt when a card comes back", () => {
    const t = setup();
    t.later(0);
    t.later(CARD_STALL_MINUTES);
    const first = t.watch.attemptOf("app", "APP-1");
    t.status("ready");
    expect(t.later(5 * CARD_STALL_MINUTES)).toEqual([]);
    expect(t.watch.attemptOf("app", "APP-1")).toBeNull();
    t.status("in_progress");
    t.later(0);
    expect(t.watch.attemptOf("app", "APP-1")).not.toBe(first);
    expect(t.journal()).toEqual([]);
  });
});

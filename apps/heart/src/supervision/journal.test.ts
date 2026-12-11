import { describe, expect, it } from "vitest";
import { Db } from "../db/database";
import { DbStepJournal } from "./journal";
import { Supervisor } from "./supervisor";

describe("DbStepJournal", () => {
  it("records each ladder step per attempt in the state database, oldest first", () => {
    const db = new Db(":memory:");
    const journal = new DbStepJournal(db);
    let now = Date.parse("2026-12-10T10:00:00Z");
    const sup = new Supervisor({
      clock: () => now,
      processes: { read: () => null },
      settings: () => ({ stallMinutes: 20, toolStallMinutes: 15, attemptCapMinutes: 0 }),
      journal,
    });
    sup.start("A-1");
    sup.start("A-2");
    for (let i = 0; i < 2; i++) {
      now += 20 * 60_000;
      sup.tick("A-1");
    }
    expect(journal.steps("A-1")).toEqual([
      expect.objectContaining({ attempt: "A-1", step: "nudge", state: "stalled", at: now - 20 * 60_000 }),
      expect.objectContaining({ attempt: "A-1", step: "kill-and-resume", state: "stalled", at: now }),
    ]);
    expect(journal.steps("A-2")).toEqual([]);
    db.close();
  });

  it("escalates at the cap when the database already holds the attempt's wrap-up", () => {
    const db = new Db(":memory:");
    let now = Date.parse("2026-12-10T10:00:00Z");
    new DbStepJournal(db).record({
      attempt: "A-1",
      step: "resume-with-wrap-up",
      state: "working",
      reason: "it reached the attempt cap",
      at: now,
    });
    const sup = new Supervisor({
      clock: () => now,
      processes: { read: () => null },
      settings: () => ({ stallMinutes: 0, toolStallMinutes: 0, attemptCapMinutes: 60 }),
      journal: new DbStepJournal(db),
    });
    sup.start("A-1");
    now += 60 * 60_000;
    expect(sup.tick("A-1").decision.step).toBe("escalate");
    db.close();
  });
});

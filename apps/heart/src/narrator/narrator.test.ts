import { join } from "node:path";
import type { NewEvent } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { Db } from "../db/database";
import { EventConsumers } from "../events/consumers";
import { EventLog } from "../events/log";
import { NARRATOR_CONSUMER, Narrator, type NarratorDeps } from "./narrator";

const open: Array<{ db: Db; consumers: EventConsumers }> = [];
afterEach(() => {
  for (const { db, consumers } of open.splice(0)) {
    consumers.stop();
    db.close();
  }
});

/** One process of the heart on `file`; calling it again after the first is a restart. */
function boot(file: string, deps: Partial<NarratorDeps> = {}) {
  const db = new Db(file);
  const log = new EventLog(db, { now: () => new Date("2026-12-20T10:15:00Z") });
  const consumers = new EventConsumers({ db, log, report: () => {}, retryMs: 1, maxRetryMs: 5 });
  open.push({ db, consumers });
  const narrator = new Narrator({ db, ...deps });
  consumers.register(NARRATOR_CONSUMER, (e) => narrator.narrate(e));
  return { db, log, consumers, narrator };
}

const phase = (state: "started" | "ended"): NewEvent => ({
  kind: "card.phase_changed",
  project: "boros",
  card: "boros#1",
  actor: "heart",
  data: { phase: "fang", state, attempt: 1, session: null, runtime: null, model: null },
});
const merged: NewEvent = {
  kind: "card.merged",
  project: "boros",
  card: "boros#1",
  actor: "heart",
  data: { pr: 7 },
};

describe("the narrator", () => {
  it("records exactly one narration with what, why and what boros did for each event", async () => {
    const { log, consumers, narrator } = boot(":memory:");
    const events: NewEvent[] = [
      merged,
      { kind: "card.created", project: "boros", card: "boros#2", actor: "heart", data: { type: "feat" } },
      {
        kind: "card.status_changed",
        project: "boros",
        card: "boros#2",
        actor: "heart",
        data: { from: "ready", to: "blocked" },
      },
      {
        kind: "eat.changed",
        project: "",
        card: null,
        actor: "heart",
        data: { state: "paused", reason: "usage" },
      },
      {
        kind: "quota.refused",
        project: "",
        card: null,
        actor: "heart",
        data: { runtime: "claude", window: "session", resetsAt: null },
      },
      { kind: "heart.started", project: "", card: null, actor: "heart", data: { version: "v0.5.1" } },
      { kind: "connectivity.changed", project: "", card: null, actor: "heart", data: { state: "offline" } },
    ];
    for (const e of events) log.append(e);
    await consumers.idle();
    const all = narrator.list(null);
    expect(all).toHaveLength(events.length);
    for (const n of all) {
      expect(n.what.length).toBeGreaterThan(0);
      expect(n.why.length).toBeGreaterThan(0);
      expect(n.did.length).toBeGreaterThan(0);
    }
    expect(new Set(all.map((n) => n.event)).size).toBe(events.length);
  });

  it("narrates a replayed event once", async () => {
    const { log, consumers, narrator } = boot(":memory:");
    log.append(merged);
    await consumers.idle();
    consumers.rewind(NARRATOR_CONSUMER);
    await consumers.idle();
    expect(narrator.list(null)).toHaveLength(1);
  });

  it("groups the routine events of one hour and keeps a notable event alone", async () => {
    const { log, consumers, narrator } = boot(":memory:");
    log.append(phase("started"));
    log.append(phase("ended"));
    log.append({
      kind: "board.listed",
      project: "boros",
      card: null,
      actor: "heart",
      data: { project: "boros" },
    });
    log.append(merged);
    await consumers.idle();
    const [alone, ...routine] = narrator.list(null);
    expect(new Set(routine.map((n) => n.group)).size).toBe(1);
    expect(routine).toHaveLength(3);
    expect(alone?.group).toBe(`event:${alone?.event}`);
    expect(alone?.group).not.toBe(routine[0]?.group);
  });

  it("loses no narration across a restart", async () => {
    const file = join(tempDir("narrator"), "state.db");
    const first = boot(file);
    first.log.append(phase("started"));
    await first.consumers.idle();
    first.consumers.stop();
    first.db.close();
    open.length = 0;
    // The heart is down while events are logged, then starts again.
    const seed = new Db(file);
    new EventLog(seed, { now: () => new Date("2026-12-20T10:20:00Z") }).append(phase("ended"));
    seed.close();
    const second = boot(file);
    await second.consumers.idle();
    expect(second.narrator.list(null).map((n) => n.event)).toEqual([2, 1]);
    expect(new Set(second.narrator.list(null).map((n) => n.group)).size).toBe(1);
  });
});

describe("the language of a narration", () => {
  it("follows the user's language when the writing role answers", async () => {
    const seen: string[] = [];
    const { log, consumers, narrator } = boot(":memory:", {
      language: () => "pt-BR",
      write: async ({ language, facts }) => {
        seen.push(language);
        return { what: `[${language}] ${facts.what}`, why: "porque", did: "fez" };
      },
    });
    log.append(merged);
    await consumers.idle();
    const [n] = narrator.list(null);
    expect(seen).toEqual(["pt-BR"]);
    expect(n).toMatchObject({ language: "pt-BR", source: "role", why: "porque", did: "fez" });
  });

  it("falls back to the fixed English template when the writing role fails", async () => {
    const warnings: string[] = [];
    const { log, consumers, narrator } = boot(":memory:", {
      language: () => "pt-BR",
      write: async () => {
        throw new Error("quota");
      },
      warn: (m) => warnings.push(m),
    });
    log.append(merged);
    await consumers.idle();
    const [n] = narrator.list(null);
    expect(n).toMatchObject({ language: "en", source: "template" });
    expect(n?.what).toBe("card boros#1 was merged with pull request #7.");
    expect(warnings[0]).toContain("the writing role failed");
  });

  it("falls back to the template when the writing role answers with an empty text", async () => {
    const { log, consumers, narrator } = boot(":memory:", {
      write: async () => ({ what: " ", why: "x", did: "y" }),
    });
    log.append(merged);
    await consumers.idle();
    expect(narrator.list(null)[0]?.source).toBe("template");
  });
});

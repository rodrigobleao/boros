import { join } from "node:path";
import type { NewEvent } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { Db } from "../db/database";
import { EventConsumers } from "../events/consumers";
import { EventLog } from "../events/log";
import { narrationLanguage, tagOf } from "./language";
import {
  NARRATOR_CONSUMER,
  type NarrationInput,
  Narrator,
  type NarratorDeps,
  WRITE_BATCH,
  WRITE_EVERY_MS,
} from "./narrator";
import { parseNarrations, sessionWriter } from "./writer";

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
  const log = new EventLog(db, { now: deps.now ?? (() => new Date("2026-12-20T10:15:00Z")) });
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
      {
        kind: "card.status_changed",
        project: "boros",
        card: "boros#2",
        actor: "heart",
        data: { from: "ready", to: "in_progress" },
      },
      {
        kind: "card.status_changed",
        project: "boros",
        card: "boros#2",
        actor: "heart",
        data: { from: "blocked", to: "ready" },
      },
      {
        kind: "eat.changed",
        project: "",
        card: null,
        actor: "heart",
        data: { state: "eating", reason: null },
      },
      {
        kind: "quota.reset",
        project: "",
        card: null,
        actor: "heart",
        data: { runtime: "claude", window: "session" },
      },
      {
        kind: "incident.changed",
        project: "",
        card: null,
        actor: "heart",
        data: { incident: 1, detector: "disk", from: null, to: "open", severity: "critical", count: 1 },
      },
      {
        kind: "incident.changed",
        project: "",
        card: null,
        actor: "heart",
        data: { incident: 2, detector: "machine", from: null, to: "open", severity: "warning", count: 2 },
      },
      { kind: "heart.started", project: "", card: null, actor: "heart", data: { version: "v0.5.1" } },
      { kind: "heart.stopped", project: "", card: null, actor: "heart", data: { version: "v0.5.0" } },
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
    const whats = all.map((n) => n.what).join("\n");
    // A start, a merge, a stop, a retry, the pauses and their resumes, an update, a disk and a machine problem.
    for (const said of [
      "card boros#2 moved from ready to in_progress.",
      "card boros#1 was merged with pull request #7.",
      "card boros#2 moved from ready to blocked.",
      "Eating is paused.",
      "Eating is eating.",
      "The claude session quota refused work.",
      "The claude session quota reset.",
      "boros stopped on version v0.5.0.",
      "boros started on version v0.5.1.",
      "The connection is offline.",
    ])
      expect(whats).toContain(said);
    expect(whats).toContain("moved from blocked to ready");
    expect(whats).toContain("Incident 1 (disk");
    expect(whats).toContain("Incident 2 (machine");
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

/** A clock the test moves, and a writing role that records what it was asked. */
function world(language = "pt-BR") {
  let at = Date.parse("2026-12-20T10:15:00Z");
  const asked: NarrationInput[] = [];
  const deps: Partial<NarratorDeps> = {
    now: () => new Date(at),
    language: () => language,
    write: async (input) => {
      asked.push(input);
      return input.items.map((item) => ({
        what: `[${input.language}] ${item.facts.what}`,
        why: "porque",
        did: "fez",
      }));
    },
  };
  return {
    asked,
    deps,
    pass: (ms: number) => {
      at += ms;
    },
  };
}
const listed = (project = "boros"): NewEvent => ({
  kind: "board.listed",
  project,
  card: null,
  actor: "heart",
  data: { project },
});
const pausedForUsage: NewEvent = {
  kind: "eat.changed",
  project: "",
  card: null,
  actor: "heart",
  data: { state: "paused", reason: "usage" },
};

describe("the language of a narration", () => {
  it("follows the user's language when the writing role answers", async () => {
    const w = world();
    const { log, consumers, narrator } = boot(":memory:", w.deps);
    log.append(merged);
    await consumers.idle();
    const [n] = narrator.list(null);
    expect(w.asked.map((a) => a.language)).toEqual(["pt-BR"]);
    expect(w.asked[0]?.items).toEqual([
      {
        kind: "card.merged",
        facts: {
          what: "card boros#1 was merged with pull request #7.",
          why: "Its checks and review passed.",
          did: "boros closed the card and goes on with the next one.",
        },
      },
    ]);
    expect(n).toMatchObject({
      language: "pt-BR",
      source: "role",
      what: "[pt-BR] card boros#1 was merged with pull request #7.",
      why: "porque",
      did: "fez",
    });
  });

  it("falls back to the fixed English template when the writing role fails", async () => {
    const warnings: string[] = [];
    let calls = 0;
    const w = world();
    const { log, consumers, narrator } = boot(":memory:", {
      ...w.deps,
      write: async () => {
        calls += 1;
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
    // A failed narration keeps its template for good: the role is not asked for it again.
    w.pass(WRITE_EVERY_MS);
    log.append(listed());
    await consumers.idle();
    expect(calls).toBe(1);
  });

  it("falls back to the template when the writing role answers with an empty text", async () => {
    const w = world();
    const { log, consumers, narrator } = boot(":memory:", {
      ...w.deps,
      write: async () => [{ what: " ", why: "x", did: "y" }],
    });
    log.append(merged);
    await consumers.idle();
    expect(narrator.list(null)[0]).toMatchObject({ source: "template", language: "en" });
  });

  it("keeps the template of the one narration of a batch the writing role left out", async () => {
    const w = world();
    let room = false;
    const { log, consumers, narrator } = boot(":memory:", {
      ...w.deps,
      mayWrite: () => room,
      write: async ({ items }) => items.map((_, i) => (i === 0 ? null : { what: "o", why: "p", did: "q" })),
    });
    log.append(merged);
    log.append({ ...merged, card: "boros#3" });
    await consumers.idle();
    room = true;
    log.append({ ...merged, card: "boros#4" });
    await consumers.idle();
    expect(narrator.list(null).map((n) => n.source)).toEqual(["role", "role", "template"]);
  });
});

describe("what the writing role costs", () => {
  it("does not ask the writing role for routine events while their hour is open", async () => {
    const w = world();
    const { log, consumers, narrator } = boot(":memory:", w.deps);
    for (let i = 0; i < 5; i++) {
      log.append(listed());
      w.pass(60_000);
    }
    await consumers.idle();
    expect(w.asked).toHaveLength(0);
    expect(narrator.list(null).map((n) => n.source)).toEqual(Array(5).fill("template"));
  });

  it("asks the writing role once for a whole hour of routine events, one text per distinct narration", async () => {
    const w = world();
    const { log, consumers, narrator } = boot(":memory:", w.deps);
    for (let i = 0; i < 40; i++) {
      log.append(listed());
      await consumers.idle();
      w.pass(60_000);
    }
    log.append(phase("started"));
    await consumers.idle();
    expect(w.asked).toHaveLength(0);
    // The hour is over: the next event brings the one call for its group.
    w.pass(60 * 60_000);
    log.append(listed());
    await consumers.idle();
    expect(w.asked).toHaveLength(1);
    expect(w.asked[0]?.items.map((i) => i.kind)).toEqual(["board.listed", "card.phase_changed"]);
    const all = narrator.list(null);
    expect(all.filter((n) => n.source === "role")).toHaveLength(42);
    expect(all.every((n) => n.language === "pt-BR")).toBe(true);
  });

  it("asks the writing role at most once per interval, then for everything that waited", async () => {
    const w = world();
    const { log, consumers, narrator } = boot(":memory:", w.deps);
    log.append(merged);
    await consumers.idle();
    for (const card of ["boros#3", "boros#4", "boros#5"]) {
      w.pass(60_000);
      log.append({ ...merged, card });
      await consumers.idle();
    }
    expect(w.asked).toHaveLength(1);
    w.pass(WRITE_EVERY_MS);
    log.append(listed());
    await consumers.idle();
    expect(w.asked).toHaveLength(2);
    expect(w.asked[1]?.items).toHaveLength(4);
    expect(narrator.list(null).every((n) => n.source === "role")).toBe(true);
  });

  it("does not ask the writing role while the usage budget is used up, and catches up when it is back", async () => {
    const w = world();
    let room = false;
    const { log, consumers, narrator } = boot(":memory:", { ...w.deps, mayWrite: () => room });
    log.append(pausedForUsage);
    log.append(merged);
    await consumers.idle();
    expect(w.asked).toHaveLength(0);
    expect(narrator.list(null).map((n) => n.source)).toEqual(["template", "template"]);
    room = true;
    log.append(listed());
    await consumers.idle();
    expect(w.asked).toHaveLength(1);
    expect(narrator.list(null).map((n) => n.source)).toEqual(["role", "role", "role"]);
  });

  it("gives one call a bounded number of texts and leaves the rest for the next", async () => {
    const w = world();
    let room = false;
    const { log, consumers, narrator } = boot(":memory:", { ...w.deps, mayWrite: () => room });
    for (let i = 0; i < WRITE_BATCH + 5; i++) log.append({ ...merged, card: `boros#${i + 10}` });
    await consumers.idle();
    room = true;
    log.append(listed());
    await consumers.idle();
    expect(w.asked.map((a) => a.items.length)).toEqual([WRITE_BATCH]);
    w.pass(WRITE_EVERY_MS);
    log.append(listed());
    await consumers.idle();
    expect(w.asked.map((a) => a.items.length)).toEqual([WRITE_BATCH, 6]);
    expect(narrator.list(null, 500).every((n) => n.source === "role")).toBe(true);
  });

  it("asks again after a restart for a batch whose answer never came, and not sooner than the interval", async () => {
    const file = join(tempDir("narrator"), "state.db");
    const w = world();
    const first = boot(file, { ...w.deps, write: () => new Promise(() => {}) });
    first.log.append(merged);
    await new Promise((r) => setTimeout(r, 20));
    // The heart restarts while the role is writing: its answer is lost.
    first.consumers.stop();
    first.db.close();
    open.length = 0;
    const second = boot(file, w.deps);
    await second.consumers.idle();
    expect(w.asked).toHaveLength(0);
    expect(second.narrator.list(null).map((n) => n.source)).toEqual(["template"]);
    w.pass(WRITE_EVERY_MS);
    second.log.append(listed());
    await second.consumers.idle();
    expect(w.asked).toHaveLength(1);
    expect(second.narrator.list(null).map((n) => n.source)).toEqual(["role", "role"]);
  });
});

describe("where the narration language comes from", () => {
  it("prefers the language kv holds, then the machine's locale, then English", () => {
    const none = () => null;
    expect(narrationLanguage(() => "pt-BR", { LANG: "en_US.UTF-8" })).toBe("pt-BR");
    expect(narrationLanguage(none, { LANG: "pt_BR.UTF-8" })).toBe("pt-BR");
    expect(narrationLanguage(none, { LC_ALL: "es_ES.UTF-8", LANG: "pt_BR.UTF-8" })).toBe("es-ES");
    expect(narrationLanguage(none, { LANG: "C" })).toBe("en");
    expect(tagOf("fr")).toBe("fr");
  });

  it("does not ask the writing role for English", async () => {
    const w = world("en-US");
    const { log, consumers, narrator } = boot(":memory:", w.deps);
    log.append(merged);
    await consumers.idle();
    expect(w.asked).toHaveLength(0);
    expect(narrator.list(null)[0]?.source).toBe("template");
  });
});

describe("the session-backed writing role", () => {
  const input = (): NarrationInput => ({
    language: "pt-BR",
    items: [
      { kind: "card.merged", facts: { what: "a", why: "b", did: "c" } },
      { kind: "board.listed", facts: { what: "d", why: "e", did: "f" } },
    ],
  });
  const sessions = (text: string, extra: Record<string, unknown> = {}) => {
    const ended: string[] = [];
    const sent: string[] = [];
    let started = 0;
    return {
      ended,
      sent,
      started: () => started,
      api: {
        start: () => {
          started += 1;
          return { id: "s1" };
        },
        send: async (_id: string, said: string) => {
          sent.push(said);
          return { text, isError: false, costUsd: 0, tokens: 0, ...extra };
        },
        end: (id: string) => {
          ended.push(id);
        },
      } as never,
    };
  };

  it("writes a whole batch in one session, reads the block and ends the session", async () => {
    const s = sessions(
      '```boros-narration\n[{"n":2,"what":"x","why":"y","did":"z"},{"n":1,"what":"a","why":"b","did":"c"}]\n```',
    );
    expect(await sessionWriter(s.api)(input())).toEqual([
      { what: "a", why: "b", did: "c" },
      { what: "x", why: "y", did: "z" },
    ]);
    expect(s.started()).toBe(1);
    expect(s.sent[0]).toContain("Language: pt-BR");
    expect(s.sent[0]).toContain('{"n":2,"event":"board.listed","what":"d","why":"e","did":"f"}');
    expect(s.ended).toEqual(["s1"]);
  });

  it("fails without the block, so the template stands in", async () => {
    const s = sessions("no block");
    await expect(sessionWriter(s.api)(input())).rejects.toThrow("boros-narration");
    expect(parseNarrations("```boros-narration\n{}\n```", 1)).toBeNull();
    expect(parseNarrations('```boros-narration\n[{"n":1,"what":"a"},{"n":9}]\n```', 2)).toEqual([null, null]);
  });

  it("fails when the runtime refused for quota", async () => {
    const s = sessions("", { quota: { window: "session", resetsAt: null } });
    await expect(sessionWriter(s.api)(input())).rejects.toThrow("quota");
  });
});

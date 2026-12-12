import { join } from "node:path";
import type { SessionKind } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { Hub } from "../core/hub";
import { Db } from "../db/database";
import { FakeAdapter } from "../runtimes/fake";
import { SettingsStore } from "../settings/store";
import { SessionManager, type StartSession } from "./manager";
import { StartLimiter, startLimiterLines } from "./start-limiter";

const brain = join(import.meta.dirname, "../../../../brain");

/** A limiter on a clock the test moves, with `busy` sessions that are not fangs working. */
function limiter(limits = { startsPerMinute: 6, maxConcurrent: 4 }) {
  let clock = Date.parse("2026-12-10T22:30:00Z");
  const state = { busy: 0 };
  const started: string[] = [];
  const l = new StartLimiter({
    limits: () => limits,
    busy: () => state.busy,
    now: () => new Date(clock),
    timer: () => () => {},
  });
  /** Start a session the way SessionManager does: now when allowed, else through the queue. */
  const start = (id: string, kind: SessionKind) => {
    const go = () => {
      started.push(id);
      if (kind !== "fang") state.busy++;
    };
    if (l.tryNow(kind)) {
      go();
      return () => {};
    }
    return l.admit({ id, kind, project: "app", title: id }, go);
  };
  const advance = (ms: number) => {
    clock += ms;
    l.pump();
  };
  return { l, state, started, start, advance };
}

describe("StartLimiter", () => {
  it("starts at most startsPerMinute sessions in any minute and releases the rest as the minute passes", () => {
    const t = limiter({ startsPerMinute: 6, maxConcurrent: 100 });
    for (let i = 0; i < 14; i++) t.start(`judge-${i}`, "judge");
    expect(t.started).toHaveLength(6);
    t.advance(30_000);
    expect(t.started).toHaveLength(6);
    t.advance(30_000);
    expect(t.started).toHaveLength(12);
    t.advance(60_000);
    expect(t.started).toHaveLength(14);
  });

  it("holds sessions that are not fangs at maxConcurrent, while fangs pass the rate only", () => {
    const t = limiter({ startsPerMinute: 100, maxConcurrent: 2 });
    t.start("judge-1", "judge");
    t.start("judge-2", "judge");
    t.start("judge-3", "judge");
    t.start("fang-1", "fang");
    t.start("fang-2", "fang");
    t.start("fang-3", "fang");
    expect(t.started).toEqual(["judge-1", "judge-2", "fang-1", "fang-2", "fang-3"]);
    // One judge ends: the waiting one starts.
    t.state.busy--;
    t.l.pump();
    expect(t.started.at(-1)).toBe("judge-3");
  });

  it("releases waiting starts by priority: fangs and reviews before chats, then scope questions and research", () => {
    const t = limiter({ startsPerMinute: 1, maxConcurrent: 100 });
    t.start("first", "fang");
    t.start("scope-question", "judge");
    t.start("research", "research");
    t.start("interview", "head");
    t.start("review", "chew");
    t.start("fang", "fang");
    for (let i = 0; i < 5; i++) t.advance(60_000);
    expect(t.started).toEqual(["first", "review", "fang", "interview", "scope-question", "research"]);
  });

  it("never drops a waiting start: only cancelling it takes it out of the queue", () => {
    const t = limiter({ startsPerMinute: 1, maxConcurrent: 100 });
    t.start("a", "judge");
    t.start("b", "judge");
    const cancelC = t.start("c", "judge");
    expect(t.l.waiting("b")).toBe(true);
    cancelC();
    expect(t.l.waiting("c")).toBe(false);
    t.advance(60_000);
    t.advance(60_000);
    t.advance(60_000);
    expect(t.started).toEqual(["a", "b"]);
  });

  it("a new start waits behind the queue instead of jumping it once the minute passes", () => {
    const t = limiter({ startsPerMinute: 1, maxConcurrent: 100 });
    t.start("a", "judge");
    t.start("b", "judge");
    // The minute passed but nothing pumped yet: the waiting start goes first.
    t.advance(0);
    t.l.pump();
    t.advance(60_000);
    t.start("c", "judge");
    expect(t.started).toEqual(["a", "b"]);
  });

  it("shows its queue, its limits and when the next start may go", () => {
    const t = limiter({ startsPerMinute: 2, maxConcurrent: 4 });
    t.start("a", "judge");
    t.start("b", "head");
    t.start("c", "judge");
    t.start("d", "chew");
    const view = t.l.view();
    expect(view).toMatchObject({ startsPerMinute: 2, maxConcurrent: 4, startsLastMinute: 2, busy: 2 });
    expect(view.queue.map((q) => [q.id, q.kind])).toEqual([
      ["d", "chew"],
      ["c", "judge"],
    ]);
    expect(view.nextStartAt).toBe("2026-12-10T22:31:00.000Z");
  });
});

/** A SessionManager on the fake runtime and a clock the test moves. */
function sessions(limits = { startsPerMinute: 6, maxConcurrent: 4 }) {
  const home = tempDir("start-limiter");
  const settings = new SettingsStore({
    defaultsFile: join(brain, "defaults.yaml"),
    userFile: join(home, "settings.yaml"),
    changelogFile: join(home, "changelog.jsonl"),
  });
  settings.update({
    runtimes: { fake: { enabled: true } },
    roles: {
      head: [{ runtime: "fake", tier: "reasoning" }],
      fang: [{ runtime: "fake", tier: "standard" }],
      chew: [{ runtime: "fake", tier: "reasoning" }],
      judge: [{ runtime: "fake", tier: "reasoning" }],
    },
    sessions: limits,
  });
  let clock = Date.parse("2026-12-10T22:30:00Z");
  const fake = new FakeAdapter({ respond: (_opts, text) => `answer to ${text}` });
  const manager = new SessionManager({
    db: new Db(":memory:"),
    hub: new Hub(),
    settings,
    adapters: { fake },
    transcriptsDir: join(home, "transcripts"),
    usage: { onRateLimit: () => {} },
    isolated: () => true,
    brainVersion: "1.0.0",
    tempRoot: join(home, "tmp"),
    now: () => new Date(clock),
  });
  const start = (kind: StartSession["kind"], title: string) =>
    manager.start({
      project: "app",
      kind,
      role: kind === "fang" ? "fang" : kind === "chew" ? "chew" : kind === "head" ? "head" : "judge",
      risk: "high",
      title,
      cardId: null,
      cwd: home,
      level: kind === "fang" ? "executor" : "investigator",
      instructions: "",
      readDirs: [],
      skillDirs: [],
      allowWebSearch: false,
    });
  const advance = (ms: number) => {
    clock += ms;
    manager.limiter.pump();
  };
  return { manager, fake, start, advance };
}

describe("StartLimiter > spend alarm pause (HEART-168)", () => {
  const MINUTE = 60_000;
  const pauseFor = (t: ReturnType<typeof limiter>, minutes: number, kept = () => false) => {
    const now = Date.parse("2026-12-10T22:30:00Z");
    t.l.pause({
      since: new Date(now).toISOString(),
      until: new Date(now + minutes * MINUTE).toISOString(),
      reason: "Spend alarm: role judge spent $40 in the last hour (limit $15).",
      kept,
    });
  };

  it("holds new sessions that are not fangs or chats, while fangs and chats still start", () => {
    const t = limiter({ startsPerMinute: 100, maxConcurrent: 100 });
    pauseFor(t, 30);
    t.start("judge-1", "judge");
    t.start("research-1", "research");
    t.start("chew-1", "chew");
    t.start("fang-1", "fang");
    t.start("head-1", "head");
    t.start("global-1", "global");
    expect(t.started).toEqual(["fang-1", "head-1", "global-1"]);
    expect(t.l.view().queue.map((q) => q.id)).toEqual(["chew-1", "judge-1", "research-1"]);
  });

  it("lifts by itself after its cool-down and releases what waited", () => {
    const t = limiter({ startsPerMinute: 100, maxConcurrent: 100 });
    pauseFor(t, 30);
    t.start("judge-1", "judge");
    t.advance(29 * MINUTE);
    expect(t.started).toEqual([]);
    expect(t.l.paused()).not.toBeNull();
    t.advance(MINUTE);
    expect(t.started).toEqual(["judge-1"]);
    expect(t.l.paused()).toBeNull();
    expect(t.l.view().pause).toBeNull();
  });

  it("releases what waited when the status or the inspector reads the view after a kept pause stops being kept", () => {
    const t = limiter({ startsPerMinute: 100, maxConcurrent: 100 });
    let kept = true;
    pauseFor(t, 30, () => kept);
    t.start("judge-1", "judge");
    t.advance(45 * MINUTE);
    kept = false;
    // The view is read first (status file, inspect_scheduler): it lifts the pause and the waiting judge starts.
    expect(t.l.view().pause).toBeNull();
    expect(t.started).toEqual(["judge-1"]);
    expect(t.l.view().queue).toEqual([]);
  });

  it("stays past its end while it is kept, and lifts once it no longer is", () => {
    const t = limiter({ startsPerMinute: 100, maxConcurrent: 100 });
    let kept = true;
    pauseFor(t, 30, () => kept);
    t.start("judge-1", "judge");
    t.advance(45 * MINUTE);
    expect(t.started).toEqual([]);
    expect(t.l.paused()?.kept).toBe(true);
    kept = false;
    expect(t.l.paused()).toBeNull();
    expect(t.started).toEqual(["judge-1"]);
  });

  it("shows the pause and the spend rate in its lines", () => {
    const t = limiter({ startsPerMinute: 100, maxConcurrent: 100 });
    pauseFor(t, 30);
    t.l.noteSpend({
      at: "2026-12-10T22:30:00.000Z",
      windowPoints: 14.25,
      minutes: 15,
      topRole: { role: "judge", usd: 40 },
    });
    const lines = startLimiterLines(t.l.view(), new Date("2026-12-10T22:30:00Z")).join("\n");
    expect(lines).toContain(
      "Spend rate of sessions that are not fangs: session window +14.3 points in 15 minutes; top role judge $40 in the last hour.",
    );
    expect(lines).toContain("Paused by the spend alarm since 2026-12-10T22:30:00.000Z");
    expect(lines).toContain("until 2026-12-10T23:00:00.000Z");
  });
});

describe("StartLimiter > selective pause (FIX-255)", () => {
  const MINUTE = 60_000;
  /** A pause that holds only the starts `held` names, as the spend alarm sets it. */
  const pauseOnly = (t: ReturnType<typeof limiter>, held: Set<string>) => {
    const now = Date.parse("2026-12-10T22:30:00Z");
    t.l.pause({
      since: new Date(now).toISOString(),
      until: new Date(now + 30 * MINUTE).toISOString(),
      reason: "Spend alarm.",
      kept: () => false,
      mayHold: (kind) => kind !== "head" && kind !== "global",
      holds: (s) => held.has(s.id),
      holding: () => "background sessions",
    });
  };

  it("starts at once the sessions the pause does not hold, of any kind, and holds only those it names", () => {
    const t = limiter({ startsPerMinute: 100, maxConcurrent: 100 });
    pauseOnly(t, new Set(["judge-scope", "fang-new"]));
    t.start("chew-review", "chew");
    t.start("judge-scope", "judge");
    t.start("judge-answer", "judge");
    t.start("fang-new", "fang");
    t.start("fang-running", "fang");
    expect(t.started).toEqual(["chew-review", "judge-answer", "fang-running"]);
    expect(t.l.view().queue.map((q) => q.id)).toEqual(["fang-new", "judge-scope"]);
    t.advance(30 * MINUTE);
    expect(t.started).toEqual(["chew-review", "judge-answer", "fang-running", "fang-new", "judge-scope"]);
  });

  it("names what it holds in its lines", () => {
    const t = limiter({ startsPerMinute: 100, maxConcurrent: 100 });
    pauseOnly(t, new Set());
    const lines = startLimiterLines(t.l.view(), new Date("2026-12-10T22:30:00Z")).join("\n");
    expect(lines).toContain("since 2026-12-10T22:30:00.000Z: background sessions wait until");
  });
});

describe("SessionManager > start limiter", () => {
  it("defaults to 6 starts per minute and 4 sessions that are not fangs at once", () => {
    const home = tempDir("start-limiter");
    const settings = new SettingsStore({
      defaultsFile: join(brain, "defaults.yaml"),
      userFile: join(home, "settings.yaml"),
      changelogFile: join(home, "changelog.jsonl"),
    });
    expect(settings.get().sessions).toEqual({ startsPerMinute: 6, maxConcurrent: 4 });
  });

  it("admits every new session through the limiter: a session past it starts its runtime only when admitted", async () => {
    const t = sessions({ startsPerMinute: 2, maxConcurrent: 10 });
    t.start("judge", "q1");
    t.start("judge", "q2");
    const third = t.start("judge", "q3");
    expect(t.fake.sessions).toHaveLength(2);
    expect(t.manager.limiter.waiting(third.id)).toBe(true);
    const turn = t.manager.send(third.id, "narrow the scope", "heart");
    t.advance(60_000);
    expect(t.fake.sessions).toHaveLength(3);
    expect((await turn).text).toContain("answer to narrow the scope");
  });

  it("holds sessions that are not fangs at sessions.maxConcurrent until one ends, while fangs keep starting", () => {
    const t = sessions({ startsPerMinute: 100, maxConcurrent: 2 });
    const first = t.start("judge", "q1");
    t.start("chew", "review");
    const waiting = t.start("judge", "q3");
    t.start("fang", "APP-1");
    t.start("fang", "APP-2");
    expect(t.fake.sessions.map((s) => s.instructions)).toHaveLength(4);
    expect(t.manager.limiter.waiting(waiting.id)).toBe(true);
    t.manager.end(first.id);
    expect(t.manager.limiter.waiting(waiting.id)).toBe(false);
    expect(t.fake.sessions).toHaveLength(5);
  });

  it("counts a chat only during its turns: a chat waiting for the user holds no slot", async () => {
    const t = sessions({ startsPerMinute: 100, maxConcurrent: 1 });
    const chat = t.start("head", "app chat");
    await t.manager.send(chat.id, "hello");
    const judge = t.start("judge", "q1");
    expect(t.manager.limiter.waiting(judge.id)).toBe(false);
  });

  it("never starts the runtime of a session closed while it waited", () => {
    const t = sessions({ startsPerMinute: 1, maxConcurrent: 10 });
    t.start("judge", "q1");
    const waiting = t.start("judge", "q2");
    t.manager.end(waiting.id);
    expect(t.manager.limiter.waiting(waiting.id)).toBe(false);
    t.advance(60_000);
    expect(t.fake.sessions).toHaveLength(1);
  });
});

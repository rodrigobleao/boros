import { join } from "node:path";
import type { Card, NewEvent, Watch } from "@boros/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tempDir } from "../../test/temp";
import { Db } from "../db/database";
import { EventConsumers } from "../events/consumers";
import { EventLog } from "../events/log";
import { inspectorTools } from "../inspector/registry";
import type { InspectorContext } from "../inspector/types";
import { relayedInspector } from "../runtimes/supervisor-process";
import { goalItems } from "./goal-view";
import { WATCH_TOOL_NAMES, watchTools } from "./tools";
import {
  DELIVERY_GIVE_UP_MS,
  DELIVERY_RETRY_GAP_MS,
  RECENT_END_MS,
  WATCH_TIMER_MS,
  WATCHES_CONSUMER,
  Watches,
} from "./watches";

const running: Array<{ db: Db; consumers: EventConsumers; watches: Watches }> = [];
afterEach(() => {
  for (const { db, consumers, watches } of running.splice(0)) {
    watches.stop();
    consumers.stop();
    db.close();
  }
});

const card = (id: string, status: Card["status"] = "ready", extra: Partial<Card> = {}): Card =>
  ({
    id,
    title: `title ${id}`,
    status,
    project: "app",
    dependsOn: [],
    consumes: [],
    produces: [],
    ...extra,
  }) as Card;

const stateOf = (t: { db: Db }, id: string): string | undefined =>
  t.db.get<{ state: string }>("SELECT state FROM watches WHERE id = ?", id)?.state;

const merged = (id: string): NewEvent => ({
  kind: "card.merged",
  project: "app",
  card: id,
  actor: "heart",
  data: { pr: 1 },
});
const status = (id: string, from: Card["status"], to: Card["status"]): NewEvent => ({
  kind: "card.status_changed",
  project: "app",
  card: id,
  actor: "heart",
  data: { from, to },
});

interface Options {
  /** The consumer reads only once `read()` is called. */
  lazy?: boolean;
  /**
   * Runs before the chat takes the turn's message: a rejection is a turn the chat never got, `"busy"` a chat that
   * takes no turn now, `"unrecorded"` a turn that ends with nothing recorded.
   */
  wake?: (text: string) => Promise<unknown>;
  /** Whether the runtime refuses the turn for quota: the chat records it and keeps it to send again. */
  quota?: () => boolean;
  /** Where the chat's quota pause stands with a turn it kept. */
  paused?: () => "waiting" | "sent" | "lost";
  /** Runs once the chat holds the turn's message: a rejection is a turn that failed after the chat took it. */
  turn?: (text: string) => Promise<void>;
  say?: (text: string, db: Db) => void;
  /** Tells the live clients a line; runs only once the line is committed. */
  tell?: (text: string) => void;
  ready?: () => Promise<void>;
  aliases?: Record<string, string>;
}

/** One process of the heart on `file`: calling it again after stop() is a restart. */
function boot(
  file: string,
  cards: Card[],
  clock = { now: new Date("2026-01-01T00:00:00Z") },
  o: Options = {},
) {
  const db = new Db(file);
  const log = new EventLog(db, { now: () => clock.now });
  const consumers = new EventConsumers({
    db,
    log,
    report: (e) => {
      throw e;
    },
  });
  const woken: string[] = [];
  const said: string[] = [];
  /** The lines the live clients were told. */
  const shown: string[] = [];
  db.run("CREATE TABLE IF NOT EXISTS test_chat(chat TEXT, text TEXT, at TEXT)");
  const published: Watch[][] = [];
  const publishedTo: string[] = [];
  const warned: string[] = [];
  const aliases = o.aliases ?? {};
  const watches = new Watches({
    db,
    now: () => clock.now,
    cards: () => cards,
    cached: () => cards,
    resolve: (_p, ref) => {
      const id = aliases[ref] ?? ref;
      const found = cards.find((c) => c.id === id || c.id.endsWith(id));
      return found ? { ok: true, id: found.id } : { ok: false, error: "no such card" };
    },
    canonical: (_p, id) => aliases[id] ?? id,
    caughtUp: () =>
      consumers.cursor(WATCHES_CONSUMER) >=
      (db.get<{ s: number }>("SELECT COALESCE(MAX(seq),0) AS s FROM events")?.s ?? 0),
    wake: async (_p, chat, text, refused) => {
      const early = await o.wake?.(text);
      if (early === "busy") return "busy";
      // A session its runtime would not resume answers before the chat records anything.
      if (early === "unrecorded") return undefined;
      // As a chat does: the message is in its history before the turn runs.
      db.run("INSERT INTO test_chat(chat, text, at) VALUES (?, ?, ?)", chat, text, clock.now.toISOString());
      if (o.quota?.()) {
        refused();
        return "waiting";
      }
      woken.push(text);
      await o.turn?.(text);
      return undefined;
    },
    paused: () => o.paused?.() ?? "waiting",
    said: (chat, text, since) =>
      db.get("SELECT 1 AS n FROM test_chat WHERE chat = ? AND text = ? AND at >= ?", chat, text, since) !==
      undefined,
    ready: o.ready,
    names: (_p, id) =>
      Object.entries(aliases)
        .filter(([, now]) => now === id)
        .map(([old]) => old),
    chat: (_p, session) => session,
    say: (_p, _chat, text) => {
      o.say?.(text, db);
      said.push(text);
      return () => {
        o.tell?.(text);
        shown.push(text);
      };
    },
    publish: (p, w) => {
      published.push(w);
      publishedTo.push(p);
    },
    warn: (m) => void warned.push(m),
  });
  running.push({ db, consumers, watches });
  const read = () => consumers.register(WATCHES_CONSUMER, (e) => watches.handle(e));
  if (!o.lazy) read();
  const settle = async () => {
    await consumers.idle();
    await watches.settled();
  };
  return {
    db,
    log,
    consumers,
    watches,
    woken,
    said,
    shown,
    published,
    publishedTo,
    warned,
    clock,
    read,
    settle,
  };
}

const file = () => join(tempDir("watches"), "state.db");
const cardsDone = (...cards: string[]) => ({ type: "cards_done", cards });
const make = (
  t: ReturnType<typeof boot>,
  condition: unknown,
  extra: { minutes?: number; goal?: boolean; title?: string } = {},
) => {
  const r = t.watches.create({
    project: "app",
    session: "s1",
    title: extra.title ?? "w",
    condition,
    ...extra,
  });
  if (!r.ok) throw new Error(r.error);
  return r;
};

describe("a watch", () => {
  it("wakes the chat exactly once when the third of three cards merges", async () => {
    const t = boot(file(), [card("a#1"), card("a#2"), card("a#3")]);
    make(t, cardsDone("a#1", "a#2", "a#3"), { title: "all three" });
    t.log.append(merged("a#1"));
    t.log.append(merged("a#2"));
    await t.settle();
    expect(t.woken).toEqual([]);
    t.log.append(merged("a#3"));
    t.log.append(merged("a#3"));
    await t.settle();
    expect(t.woken).toHaveLength(1);
    expect(t.woken[0]).toContain("a#1, a#2, a#3");
  });

  it("survives a restart with its progress and still wakes once", async () => {
    const f = file();
    const first = boot(f, [card("a#1"), card("a#2")]);
    make(first, cardsDone("a#1", "a#2"));
    first.log.append(merged("a#1"));
    await first.settle();
    first.watches.stop();
    first.consumers.stop();
    first.db.close();
    running.length = 0;
    const second = boot(f, [card("a#1"), card("a#2")]);
    second.log.append(merged("a#2"));
    await second.settle();
    expect(second.woken).toHaveLength(1);
    expect(first.woken).toEqual([]);
  });

  it("is fired at once when its cards are done as it is registered", async () => {
    const t = boot(file(), [card("a#1", "done")]);
    make(t, cardsDone("a#1"));
    await t.settle();
    expect(t.woken).toHaveLength(1);
  });

  it("is fired at once when a card is already in the awaited status", async () => {
    const t = boot(file(), [card("a#1", "blocked")]);
    make(t, { type: "card_status", card: "a#1", status: "blocked" });
    await t.settle();
    expect(t.woken).toHaveLength(1);
  });

  it("wakes on a card reaching a status", async () => {
    const t = boot(file(), [card("a#1")]);
    make(t, { type: "card_status", card: "a#1", status: "blocked" });
    t.log.append(status("a#1", "ready", "blocked"));
    await t.settle();
    expect(t.woken).toHaveLength(1);
  });

  it("makes no model call while it waits", async () => {
    const t = boot(file(), [card("a#1"), card("a#2")]);
    make(t, cardsDone("a#1", "a#2"));
    t.log.append(merged("a#1"));
    t.log.append({ kind: "heart.started", project: "", card: null, actor: "heart", data: { version: "1" } });
    await t.settle();
    expect(t.woken).toEqual([]);
    expect(t.said).toEqual([]);
  });

  it("answers the watch that exists to the same registration again", async () => {
    const t = boot(file(), [card("a#1")]);
    const a = make(t, cardsDone("a#1"));
    const b = make(t, cardsDone("a#1"));
    expect(b.id).toBe(a.id);
    expect(b.existing).toBe(true);
    t.log.append(merged("a#1"));
    await t.settle();
    expect(t.woken).toHaveLength(1);
  });

  it("answers the watch that exists to a replay that names a card by the id it has now", async () => {
    const t = boot(file(), [card("web#12")], undefined, { aliases: { "APP-3": "web#12" } });
    const a = make(t, cardsDone("#12"));
    // The row as it was saved before the card's id moved (ADR 0035).
    t.db.run(
      "UPDATE watches SET condition = ?, cards = ? WHERE id = ?",
      JSON.stringify(cardsDone("APP-3")),
      JSON.stringify(["APP-3"]),
      a.id,
    );
    const b = make(t, cardsDone("web#12"));
    expect(b).toMatchObject({ id: a.id, existing: true, ended: false });
    expect(t.db.all("SELECT id FROM watches")).toHaveLength(1);
    t.log.append(merged("APP-3"));
    await t.settle();
    expect(t.woken).toHaveLength(1);
  });

  it("answers the watch that already fired to a replay, with no second turn and no second goal line", async () => {
    const cards = [card("a#1", "done"), card("a#2")];
    const t = boot(file(), cards);
    // Already true when registered, and one that fired from an event: a replay of either tells nothing twice.
    const now = make(t, cardsDone("a#1"), { title: "now" });
    const later = make(t, cardsDone("a#2"), { title: "later" });
    const goal = make(t, cardsDone("a#1"), { title: "g", goal: true });
    cards[1] = card("a#2", "done");
    t.log.append(status("a#2", "review", "done"));
    await t.settle();
    expect(t.woken).toHaveLength(2);
    expect(t.said).toHaveLength(1);
    expect(make(t, cardsDone("a#1"), { title: "now" })).toMatchObject({ id: now.id, ended: true });
    expect(make(t, cardsDone("a#2"), { title: "later" })).toMatchObject({ id: later.id, ended: true });
    expect(make(t, cardsDone("a#1"), { title: "g", goal: true })).toMatchObject({ id: goal.id, ended: true });
    await t.settle();
    await t.watches.tick();
    expect(t.woken).toHaveLength(2);
    expect(t.said).toHaveLength(1);
    expect(t.db.all("SELECT id FROM watches")).toHaveLength(3);
  });

  it("registers anew a watch that fired once its condition stopped holding", async () => {
    const cards = [card("a#1", "done")];
    const t = boot(file(), cards);
    const first = make(t, cardsDone("a#1"));
    await t.settle();
    cards[0] = card("a#1", "ready");
    const second = make(t, cardsDone("a#1"));
    expect(second).toMatchObject({ existing: false, ended: false });
    expect(second.id).not.toBe(first.id);
    t.log.append(merged("a#1"));
    await t.settle();
    expect(t.woken).toHaveLength(2);
  });

  it("counts a merge recorded before it was registered, while the board still shows the card in its run", async () => {
    const t = boot(file(), [card("web#12", "merging")], undefined, { aliases: { "APP-3": "web#12" } });
    // The event keeps the card's old id; the board has not written done yet.
    t.log.append(merged("APP-3"));
    await t.settle();
    make(t, cardsDone("web#12"));
    await t.settle();
    expect(t.woken).toHaveLength(1);
  });

  it("does not count an old merge for a card the board shows open again", async () => {
    const t = boot(file(), [card("a#1", "ready")]);
    t.log.append(merged("a#1"));
    await t.settle();
    make(t, cardsDone("a#1"));
    await t.settle();
    expect(t.woken).toEqual([]);
  });

  it("refuses an unknown condition with the list of valid ones", () => {
    const t = boot(file(), []);
    const made = t.watches.create({
      project: "app",
      session: "s1",
      title: "x",
      condition: { type: "tuesday" },
    });
    expect(made.ok).toBe(false);
    if (!made.ok)
      for (const name of ["cards_done", "card_status", "quota_reset"]) expect(made.error).toContain(name);
  });

  it("refuses a title or a duration that does not fit", () => {
    const t = boot(file(), [card("a#1")]);
    expect(
      t.watches.create({ project: "app", session: "s", title: "", condition: cardsDone("a#1") }).ok,
    ).toBe(false);
    expect(
      t.watches.create({
        project: "app",
        session: "s",
        title: "x",
        condition: cardsDone("a#1"),
        minutes: 1.5,
      }).ok,
    ).toBe(false);
  });

  it("names a card by an issue shorthand and an old id, and matches its events under either", async () => {
    const t = boot(file(), [card("web#12")], undefined, { aliases: { "APP-3": "web#12" } });
    make(t, cardsDone("#12"));
    make(t, { type: "card_status", card: "APP-3", status: "blocked" }, { title: "legacy" });
    t.log.append({ ...status("APP-3", "ready", "blocked") });
    t.log.append(merged("APP-3"));
    await t.settle();
    expect(t.woken).toHaveLength(2);
  });
});

describe("the end of a watch", () => {
  it("expires at its time by the timer alone, with a line in the chat and no turn", async () => {
    const t = boot(file(), [card("a#1")]);
    const made = make(t, cardsDone("a#1"), { minutes: 5 });
    t.clock.now = new Date("2026-01-01T00:04:00Z");
    await t.watches.tick();
    expect(stateOf(t, made.id)).toBe("active");
    t.clock.now = new Date("2026-01-01T00:06:00Z");
    // No event is appended: the timer both expires the watch and writes its line.
    await t.watches.tick();
    expect(stateOf(t, made.id)).toBe("expired");
    expect(t.said).toEqual(['Watch "w" expired before its condition held.']);
    expect(t.watches.list("app")).toEqual([]);
    t.log.append(merged("a#1"));
    await t.settle();
    await t.watches.tick();
    expect(t.said).toHaveLength(1);
    expect(t.woken).toEqual([]);
  });

  it("fires on a merge recorded before the deadline although it is read after it", async () => {
    const t = boot(file(), [card("a#1")], undefined, { lazy: true });
    const made = make(t, cardsDone("a#1"), { minutes: 5 });
    t.clock.now = new Date("2026-01-01T00:04:00Z");
    t.log.append(merged("a#1"));
    t.clock.now = new Date("2026-01-01T00:10:00Z");
    t.watches.sweep();
    expect(stateOf(t, made.id)).toBe("active");
    t.read();
    await t.settle();
    expect(t.woken).toHaveLength(1);
    expect(t.said).toEqual([]);
  });

  it("expires on an event recorded after the deadline", async () => {
    const t = boot(file(), [card("a#1")]);
    make(t, cardsDone("a#1"), { minutes: 5 });
    t.clock.now = new Date("2026-01-01T00:06:00Z");
    t.log.append(merged("a#1"));
    await t.settle();
    expect(t.woken).toEqual([]);
    expect(t.said[0]).toContain("expired");
  });

  it("tells a goal's duration from the event, not from when it was read", async () => {
    const t = boot(file(), [card("a#1")], undefined, { lazy: true });
    make(t, cardsDone("a#1"), { goal: true, title: "g", minutes: 600 });
    t.clock.now = new Date("2026-01-01T01:00:00Z");
    t.log.append(merged("a#1"));
    t.clock.now = new Date("2026-01-01T05:00:00Z");
    t.read();
    await t.settle();
    expect(t.said).toEqual(['Goal "g" done in 1 h.']);
  });

  it("can be cancelled and then never wakes; a repeat says it was cancelled", async () => {
    const t = boot(file(), [card("a#1")]);
    const made = make(t, cardsDone("a#1"));
    expect(t.watches.cancel("app", made.id)).toBe("cancelled");
    expect(t.watches.cancel("app", made.id)).toBe("already_cancelled");
    t.log.append(merged("a#1"));
    await t.settle();
    expect(t.woken).toEqual([]);
  });

  it("refuses to cancel a watch past its deadline, and a fired one", async () => {
    const t = boot(file(), [card("a#1"), card("a#2")]);
    const late = make(t, cardsDone("a#1"), { minutes: 5, title: "late" });
    const fired = make(t, cardsDone("a#2"), { title: "fired" });
    t.log.append(merged("a#2"));
    await t.settle();
    t.clock.now = new Date("2026-01-01T00:06:00Z");
    expect(t.watches.cancel("app", late.id)).toBe("expired");
    expect(t.watches.cancel("app", fired.id)).toBe("not_found");
  });

  it("leaves a watch cancelled after its deadline to the events recorded before it", async () => {
    const t = boot(file(), [card("a#1")], undefined, { lazy: true });
    const made = make(t, cardsDone("a#1"), { minutes: 5 });
    t.clock.now = new Date("2026-01-01T00:04:00Z");
    t.log.append(merged("a#1"));
    t.clock.now = new Date("2026-01-01T00:10:00Z");
    expect(t.watches.cancel("app", made.id)).toBe("deadline_passed");
    expect(stateOf(t, made.id)).toBe("active");
    t.read();
    await t.settle();
    expect(stateOf(t, made.id)).toBe("fired");
    expect(t.woken).toHaveLength(1);
  });

  it("sends the chats their lists from the timer while a watch's turn is still running", async () => {
    let release: () => void = () => {};
    const slow = new Promise<void>((r) => {
      release = r;
    });
    const t = boot(file(), [card("a#1"), card("a#2")], undefined, { wake: () => slow });
    make(t, cardsDone("a#1"));
    t.watches.create({ project: "web", session: "s2", title: "g", condition: cardsDone("a#2"), goal: true });
    t.log.append(merged("a#1"));
    await t.consumers.idle();
    await vi.waitFor(() => expect(t.publishedTo).toContain("web"));
    const before = t.publishedTo.length;
    // The turn of app's watch has not ended: the timer still refreshes the goal of the other project.
    const tick = t.watches.tick();
    await vi.waitFor(() => expect(t.publishedTo.slice(before)).toContain("web"));
    expect(t.woken).toEqual([]);
    release();
    await tick;
    expect(t.woken).toHaveLength(1);
  });

  it("writes a goal's line and its delivered mark together, so a failure between them repeats nothing", async () => {
    let fail = true;
    const t = boot(file(), [card("a#1")], undefined, {
      say: (text, db) => {
        db.run("INSERT INTO lines(text) VALUES (?)", text);
        if (fail) throw new Error("crashed after the line");
      },
    });
    t.db.run("CREATE TABLE lines(text TEXT NOT NULL)");
    make(t, cardsDone("a#1"), { goal: true, title: "g" });
    t.log.append(merged("a#1"));
    await t.settle();
    // The failed try left neither the line nor the mark.
    expect(t.db.all("SELECT text FROM lines")).toEqual([]);
    fail = false;
    await t.watches.tick();
    await t.watches.tick();
    expect(t.db.all("SELECT text FROM lines")).toHaveLength(1);
  });

  it("is delivered again after a failed delivery and after a restart in between", async () => {
    const f = file();
    let fail = true;
    const first = boot(f, [card("a#1")], undefined, {
      wake: async () => {
        if (fail) throw new Error("no chat");
      },
    });
    make(first, cardsDone("a#1"));
    first.log.append(merged("a#1"));
    await first.settle();
    expect(first.woken).toEqual([]);
    fail = false;
    await first.watches.tick();
    expect(first.woken).toHaveLength(1);
    await first.watches.tick();
    expect(first.woken).toHaveLength(1);
    // A heart that stopped before it could deliver delivers when it comes back.
    const g = file();
    const a = boot(g, [card("a#1")], undefined, { wake: () => Promise.reject(new Error("down")) });
    make(a, cardsDone("a#1"));
    a.log.append(merged("a#1"));
    await a.settle();
    a.watches.stop();
    a.consumers.stop();
    a.db.close();
    running.length = 0;
    const b = boot(g, [card("a#1")]);
    await b.watches.tick();
    expect(b.woken).toHaveLength(1);
  });

  it("is told again when a goal's chat line fails, and when an expiry line does", async () => {
    let broken = true;
    const t = boot(file(), [card("a#1"), card("a#2")], undefined, {
      say: () => {
        if (broken) throw new Error("chat down");
      },
    });
    make(t, cardsDone("a#1"), { goal: true, title: "g" });
    make(t, cardsDone("a#2"), { minutes: 1, title: "e" });
    t.log.append(merged("a#1"));
    await t.settle();
    t.clock.now = new Date("2026-01-01T00:02:00Z");
    t.watches.sweep();
    await t.settle();
    expect(t.said).toEqual([]);
    broken = false;
    await t.watches.tick();
    expect(t.said).toHaveLength(2);
    await t.watches.tick();
    expect(t.said).toHaveLength(2);
  });

  it("gives up a delivery nobody could take for a day, and says so", async () => {
    const t = boot(file(), [card("a#1")], undefined, { wake: () => Promise.reject(new Error("no project")) });
    make(t, cardsDone("a#1"), { title: "call Ana on 555-0100" });
    t.log.append(merged("a#1"));
    await t.settle();
    // The heart keeps trying, and every try fails, until a day of tries has passed.
    const end = t.clock.now.getTime() + DELIVERY_GIVE_UP_MS - 60_000;
    while (t.clock.now.getTime() + DELIVERY_RETRY_GAP_MS / 2 <= end) {
      t.clock.now = new Date(t.clock.now.getTime() + DELIVERY_RETRY_GAP_MS / 2);
      await t.watches.tick();
    }
    t.clock.now = new Date(end);
    await t.watches.tick();
    expect(t.db.get("SELECT 1 FROM watches WHERE delivered_at IS NULL")).toBeDefined();
    t.clock.now = new Date(t.clock.now.getTime() + 120_000);
    await t.watches.tick();
    expect(t.db.get("SELECT 1 FROM watches WHERE delivered_at IS NULL")).toBeUndefined();
    expect(t.warned.at(-1)).toContain("gave up");
    // The title is the head's free text: the log names the watch by its id only.
    for (const line of t.warned) expect(line).not.toContain("Ana");
  });

  it("does not give up a watch or a goal that resolved long ago when its first try after the downtime fails", async () => {
    const f = file();
    let fail = true;
    const o: Options = {
      wake: async () => {
        if (fail) throw new Error("the chat is not back yet");
      },
      say: () => {
        if (fail) throw new Error("the chat is not back yet");
      },
    };
    const clock = { now: new Date("2026-01-01T00:00:00Z") };
    const a = boot(f, [card("a#1")], clock, o);
    make(a, cardsDone("a#1"), { title: "w" });
    make(a, cardsDone("a#1"), { title: "g", goal: true });
    make(a, { type: "quota_reset", runtime: "fake" }, { title: "e", minutes: 1 });
    a.log.append(merged("a#1"));
    await a.settle();
    const undelivered = (t: { db: Db }) => t.db.all("SELECT id FROM watches WHERE delivered_at IS NULL");
    expect(undelivered(a)).toHaveLength(3);
    a.watches.stop();
    a.consumers.stop();
    a.db.close();
    running.length = 0;
    // Two days down: the watch and the goal resolved long ago, the expiry is long past its deadline.
    clock.now = new Date(clock.now.getTime() + 2 * DELIVERY_GIVE_UP_MS);
    const b = boot(f, [card("a#1")], clock, o);
    await b.watches.tick();
    expect(b.warned.some((line) => line.includes("gave up"))).toBe(false);
    expect(undelivered(b)).toHaveLength(3);
    fail = false;
    clock.now = new Date(clock.now.getTime() + WATCH_TIMER_MS);
    await b.watches.tick();
    expect(undelivered(b)).toEqual([]);
    expect(b.woken).toEqual(['Watch "w" fired: cards a#1 are done.']);
    expect(b.said).toHaveLength(2);
  });

  it("runs its timer until it is stopped", async () => {
    vi.useFakeTimers();
    try {
      const t = boot(file(), []);
      const tick = vi.spyOn(t.watches, "tick").mockResolvedValue();
      t.watches.start();
      await vi.advanceTimersByTimeAsync(WATCH_TIMER_MS);
      expect(tick).toHaveBeenCalledTimes(1);
      t.watches.stop();
      await vi.advanceTimersByTimeAsync(WATCH_TIMER_MS * 3);
      expect(tick).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a goal", () => {
  it("shows its cards in run order with state and wait reason, updates from events and ends with one line", async () => {
    const cards = [
      card("a#1", "ready", { dependsOn: ["a#3"] }),
      card("a#2", "in_progress", {
        waiting: { reason: "waiting for the usage window to reset", since: "x" },
      }),
      card("a#3", "ready", { startQueue: { position: 1, reason: "normal" } }),
    ];
    const t = boot(file(), cards);
    make(t, cardsDone("a#1", "a#2", "a#3"), { goal: true, title: "ship" });
    expect(t.watches.list("app")[0]?.items).toEqual([
      {
        card: "a#2",
        title: "title a#2",
        status: "in_progress",
        waiting: "waiting for the usage window to reset",
      },
      { card: "a#3", title: "title a#3", status: "ready", waiting: "place 1 in the start queue (normal)" },
      { card: "a#1", title: "title a#1", status: "ready", waiting: "waits for a#3 (ready)" },
    ]);
    t.log.append(merged("a#2"));
    await t.settle();
    const last = t.published.at(-1)?.[0];
    expect(last?.items[0]).toMatchObject({ card: "a#2", status: "done", waiting: null });
    t.clock.now = new Date("2026-01-01T02:05:00Z");
    t.log.append(merged("a#1"));
    t.log.append(merged("a#3"));
    await t.settle();
    expect(t.said).toEqual(['Goal "ship" done in 2 h 5 min.']);
    expect(t.woken).toEqual([]);
    // Ended: it leaves the pinned list, and the one line above is all that says so.
    expect(t.published.at(-1)).toEqual([]);
  });

  it("sends one list for a burst of events, not one each", async () => {
    const t = boot(file(), [card("a#1"), card("a#2"), card("a#3")]);
    make(t, cardsDone("a#1", "a#2", "a#3"), { goal: true });
    await t.settle();
    const before = t.published.length;
    t.log.append(status("a#1", "ready", "in_progress"));
    t.log.append(status("a#2", "ready", "in_progress"));
    t.log.append(status("a#1", "in_progress", "review"));
    await t.settle();
    expect(t.published.length - before).toBe(1);
  });

  it("refreshes on any event of its project, not only on its cards", async () => {
    const t = boot(file(), [card("a#1")]);
    make(t, cardsDone("a#1"), { goal: true });
    const before = t.published.length;
    t.log.append({ kind: "board.listed", project: "", card: null, actor: "heart", data: { project: "app" } });
    await t.settle();
    expect(t.published.length).toBeGreaterThan(before);
  });

  it("does not finish while a card that was done is open again, and shows it open", async () => {
    const t = boot(file(), [card("a#1"), card("a#2")]);
    make(t, cardsDone("a#1", "a#2"), { goal: true, title: "g" });
    t.log.append(status("a#1", "review", "done"));
    t.log.append(status("a#1", "done", "ready"));
    t.log.append(merged("a#2"));
    await t.settle();
    expect(t.said).toEqual([]);
    const item = t.published.at(-1)?.[0]?.items.find((i) => i.card === "a#1");
    expect(item?.status).toBe("ready");
    t.log.append(merged("a#1"));
    await t.settle();
    expect(t.said).toHaveLength(1);
  });
});

describe("a goal's progress", () => {
  it("drops a card a board listing brings back open with no event of its own, and does not finish early", async () => {
    const cards = [card("a#1", "done"), card("a#2")];
    const t = boot(file(), cards);
    make(t, cardsDone("a#1", "a#2"), { goal: true, title: "g" });
    // The card left the listing and came back open: the cache changed, and no card.status_changed was recorded.
    cards[0] = card("a#1", "ready");
    t.log.append({ kind: "board.listed", project: "", card: null, actor: "heart", data: { project: "app" } });
    t.log.append(merged("a#2"));
    await t.settle();
    expect(t.said).toEqual([]);
    expect(t.watches.list("app")[0]?.items.find((i) => i.card === "a#1")?.status).toBe("ready");
    t.log.append(merged("a#1"));
    await t.settle();
    expect(t.said).toHaveLength(1);
  });

  it("keeps a merged card through a listing while the board still shows it in its run", async () => {
    const t = boot(file(), [card("a#1", "merging"), card("a#2")]);
    make(t, cardsDone("a#1", "a#2"), { goal: true, title: "g" });
    t.log.append(merged("a#1"));
    t.log.append({ kind: "board.listed", project: "", card: null, actor: "heart", data: { project: "app" } });
    t.log.append(merged("a#2"));
    await t.settle();
    expect(t.said).toHaveLength(1);
  });
});

describe("the head's watch tools", () => {
  it("register, list and cancel a watch, refusing an unknown condition and bad input", async () => {
    const t = boot(file(), [card("a#1")]);
    const tools = Object.fromEntries(watchTools(t.watches, "app", "s1").map((x) => [x.name, x]));
    expect(await tools.boros_watch?.handler({ title: "x", condition: { type: "nope" } })).toContain(
      "cards_done",
    );
    expect(await tools.boros_watch?.handler({ condition: cardsDone("a#1") })).toContain("Invalid input");
    expect(await tools.boros_goal?.handler({ title: "g", cards: ["a#1"], minutes: "soon" })).toContain(
      "Invalid input",
    );
    expect(await tools.boros_watch_cancel?.handler({})).toContain("Invalid input");
    const said = await tools.boros_watch?.handler({ title: "x", condition: cardsDone("a#1") });
    const id = /id ([\w-]+)/.exec(said ?? "")?.[1] ?? "";
    expect(await tools.boros_watch?.handler({ title: "x", condition: cardsDone("a#1") })).toContain(
      "Already watching",
    );
    expect(await tools.boros_watch_list?.handler({})).toContain(id);
    expect(await tools.boros_watch_cancel?.handler({ id })).toContain("Cancelled");
    expect(await tools.boros_watch_cancel?.handler({ id })).toContain("already cancelled");
    expect(await tools.boros_watch_list?.handler({})).toBe("No active watches.");
    t.log.append(merged("a#1"));
    await t.settle();
    expect(t.woken).toEqual([]);
  });

  it("tell the head a registration that is already true fired at once, never that it is watched or pinned", async () => {
    const t = boot(file(), [card("a#1", "done"), card("a#2", "blocked"), card("a#3")]);
    const tools = Object.fromEntries(watchTools(t.watches, "app", "s1").map((x) => [x.name, x]));
    const said = [
      await tools.boros_watch?.handler({ title: "one", condition: cardsDone("a#1") }),
      await tools.boros_watch?.handler({
        title: "two",
        condition: { type: "card_status", card: "a#2", status: "blocked" },
      }),
      await tools.boros_goal?.handler({ title: "g", cards: ["a#1"] }),
    ];
    expect(said[0]).toContain('Watch "one" fired at once');
    expect(said[1]).toContain('Watch "two" fired at once');
    expect(said[2]).toContain('Goal "g" is already done');
    for (const line of said) {
      expect(line).toMatch(/\(id [\w-]+\)/);
      expect(line).not.toMatch(/Watching|pinned \(|is already pinned/);
    }
    // Nothing of them is active or pinned, and a registration still waiting says so as before.
    expect(await tools.boros_watch_list?.handler({})).toBe("No active watches.");
    expect(await tools.boros_watch?.handler({ title: "w", condition: cardsDone("a#3") })).toContain(
      'Watching "w"',
    );
    expect(await tools.boros_goal?.handler({ title: "h", cards: ["a#3"] })).toContain('Goal "h" pinned');
    await t.settle();
    expect(t.woken).toHaveLength(2);
    expect(t.said).toEqual(['Goal "g" done in 0 s.']);
  });

  it("are in the catalogue the session supervisor relays to a head, each answered by the heart", async () => {
    const calls: Array<[string, unknown]> = [];
    const relayed = relayedInspector([...WATCH_TOOL_NAMES], {
      call: async (name, input) => {
        calls.push([name, input]);
        return `heart ran ${name}`;
      },
    });
    expect(relayed.map((x) => x.name).sort()).toEqual([...WATCH_TOOL_NAMES].sort());
    for (const tool of relayed) expect(await tool.handler({ id: "x" })).toBe(`heart ran ${tool.name}`);
    expect(calls).toHaveLength(WATCH_TOOL_NAMES.length);
    // Head tools only: the read-only inspector catalogue (the CLI's, a fang's) does not hold them.
    const reads = inspectorTools({} as InspectorContext).map((x) => x.name);
    for (const name of WATCH_TOOL_NAMES) expect(reads).not.toContain(name);
  });
});

describe("a goal's checklist", () => {
  const items = (ids: string[], cards: Card[], met: Array<[string, string | null]> = []) =>
    goalItems(ids, cards, new Map(met)).map((i) => [i.card, i.waiting]);

  it("lists finished cards in the order they finished, then running ones nearest their end first", () => {
    const cards = [
      card("a#1", "in_progress", { attemptStartedAt: "2026-01-01T03:00:00Z" }),
      card("a#2", "done", { doneAt: "2026-01-01T02:00:00Z" }),
      card("a#3", "merging"),
      card("a#4", "done", { doneAt: "2026-01-01T01:00:00Z" }),
      card("a#5", "in_progress", { attemptStartedAt: "2026-01-01T02:30:00Z" }),
      card("a#6", "review"),
    ];
    expect(items(["a#1", "a#2", "a#3", "a#4", "a#5", "a#6"], cards).map((x) => x[0])).toEqual([
      "a#4",
      "a#2",
      "a#3",
      "a#6",
      "a#5",
      "a#1",
    ]);
  });

  it("puts a card that cannot start yet after the cards it waits for, however the goal named them", () => {
    const cards = [
      card("a#1", "ready", { dependsOn: ["a#2"] }),
      card("a#2", "ready", { dependsOn: ["a#3"] }),
      card("a#3", "blocked", { attemptNote: "the review asked for changes three times" }),
      card("a#4", "ready", { startQueue: { position: 1, reason: "high · unblocks 1 card" } }),
    ];
    expect(items(["a#1", "a#2", "a#3", "a#4", "a#9"], cards)).toEqual([
      ["a#4", "place 1 in the start queue (high · unblocks 1 card)"],
      ["a#3", "the review asked for changes three times"],
      ["a#2", "waits for a#3 (blocked)"],
      ["a#1", "waits for a#2 (ready)"],
      ["a#9", null],
    ]);
  });

  it("tells each Ready card its own hold rather than its place in the queue, never another card's", () => {
    // The board's column hold is the first queued card's, copied to every Ready card: the checklist never reads it.
    const first = "it is being edited";
    const cards = [
      card("a#1", "ready", { startQueue: { position: 1, reason: "normal" }, startHold: first }),
      card("a#2", "ready", { startQueue: { position: 2, reason: "normal" }, startHold: first }),
      card("a#3", "ready", { dependsOn: ["a#1"], startHold: first }),
    ];
    const hold = (c: Card): string | null => (c.id === "a#1" ? first : null);
    expect(
      goalItems(["a#1", "a#2", "a#3"], cards, new Map(), { hold }).map((i) => [i.card, i.waiting]),
    ).toEqual([
      ["a#1", first],
      ["a#2", "place 2 in the start queue (normal)"],
      ["a#3", "waits for a#1 (ready)"],
    ]);
    // With no scheduler to ask, the place is all there is to say: the column's hold is still not the card's.
    expect(items(["a#2"], cards)).toEqual([["a#2", "place 2 in the start queue (normal)"]]);
  });

  it("lets a card start from its one dependency's branch in the merge queue: its place, not a wait", () => {
    const cards = [
      card("a#1", "merging"),
      card("a#2", "ready", { dependsOn: ["a#1"], startQueue: { position: 1, reason: "normal" } }),
      card("a#3", "ready", { startQueue: { position: 2, reason: "normal" } }),
      // Two open dependencies: the merge queue's branch does not carry the other one.
      card("a#4", "ready", { dependsOn: ["a#1", "a#3"], startQueue: { position: 3, reason: "normal" } }),
    ];
    const ids = ["a#3", "a#2", "a#4", "a#1"];
    const queued = new Set(["a#1"]);
    expect(goalItems(ids, cards, new Map(), { queued }).map((i) => [i.card, i.waiting])).toEqual([
      ["a#1", null],
      ["a#2", "place 1 in the start queue (normal)"],
      ["a#3", "place 2 in the start queue (normal)"],
      ["a#4", "waits for a#1 (merging), a#3 (ready)"],
    ]);
    // Outside the merge queue the same dependency holds the card, which then comes after the one that can start.
    expect(items(ids, cards)).toEqual([
      ["a#1", null],
      ["a#3", "place 2 in the start queue (normal)"],
      ["a#2", "waits for a#1 (merging)"],
      ["a#4", "waits for a#1 (merging), a#3 (ready)"],
    ]);
  });

  it("shows a card its own events saw done as done, with no wait reason", () => {
    const cards = [card("a#1", "review", { waiting: { reason: "CI is running again", since: "x" } })];
    expect(goalItems(["a#1"], cards, new Map([["a#1", null]]))).toEqual([
      { card: "a#1", title: "title a#1", status: "done", waiting: null },
    ]);
  });
  it("puts a card after the unfinished producer of a contract it consumes, and after cards its events saw done", () => {
    const cards = [
      card("a#1", "ready", { consumes: ["api"] }),
      card("a#2", "blocked", { produces: ["api"], attemptNote: "stopped" }),
      card("a#3", "ready", { dependsOn: ["a#5"] }),
      card("a#4", "review"),
      card("a#5", "review"),
    ];
    // a#4 and a#5 are done by the goal's own events (a#5 first); the cache has neither status nor done time yet.
    const met: Array<[string, string | null]> = [
      ["a#4", "2026-01-01T02:00:00Z"],
      ["a#5", "2026-01-01T01:00:00Z"],
    ];
    expect(items(["a#1", "a#2", "a#3", "a#4", "a#5"], cards, met)).toEqual([
      ["a#5", null],
      ["a#4", null],
      // Level with a#2 by depth, and named before it: nothing it waits for is open any more.
      ["a#2", "stopped"],
      ["a#3", null],
      ["a#1", "waits for contract api (produced by an unfinished card)"],
    ]);
  });

  it("names the long-term backlog card behind a Ready card, and how to release it", () => {
    const cards = [
      card("a#1", "ready", { dependsOn: ["a#2"] }),
      card("a#2", "ready", { dependsOn: ["a#3"] }),
      card("a#3", "backlog", { backlog: "long-term" }),
    ];
    const why = items(["a#1"], cards)[0]?.[1] ?? "";
    expect(why).toContain("waits for a#2 (ready)");
    expect(why).toContain("a#1 waits for a#3, a long-term backlog card");
    expect(why).toContain("promote_card");
  });

  it("works each card of a long chain of dependency diamonds out once", () => {
    const cards: Card[] = [card("a#0", "blocked")];
    for (let level = 1; level <= 60; level++) {
      const below = level === 1 ? ["a#0"] : [`a#${level - 1}`, `b#${level - 1}`];
      cards.push(card(`a#${level}`, "ready", { dependsOn: below }));
      cards.push(card(`b#${level}`, "ready", { dependsOn: below }));
    }
    const started = Date.now();
    expect(items(["a#60", "a#0"], cards).map((x) => x[0])).toEqual(["a#0", "a#60"]);
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});

describe("a watch's one turn", () => {
  const undelivered = (t: { db: Db }) => t.db.all("SELECT id FROM watches WHERE delivered_at IS NULL");

  it("is not sent again by a heart that stopped after the chat took it and before it was marked", async () => {
    const f = file();
    // The process dies inside the turn: the chat holds the message, the mark was never written.
    const a = boot(f, [card("a#1")], undefined, {
      turn: () => Promise.reject(new Error("the heart stopped")),
    });
    make(a, cardsDone("a#1"));
    a.log.append(merged("a#1"));
    await a.settle();
    expect(a.woken).toHaveLength(1);
    expect(undelivered(a)).toHaveLength(1);
    a.watches.stop();
    a.consumers.stop();
    a.db.close();
    running.length = 0;
    const b = boot(f, [card("a#1")]);
    await b.watches.tick();
    await b.watches.tick();
    // The chat already holds the turn: the heart that came back only marks it.
    expect(b.woken).toEqual([]);
    expect(undelivered(b)).toEqual([]);
    expect(b.db.all("SELECT text FROM test_chat")).toHaveLength(1);
  });

  it("is not sent again when it fails after the chat took it, in the same heart", async () => {
    let fail = true;
    const t = boot(file(), [card("a#1")], undefined, {
      turn: async () => {
        if (fail) throw new Error("the head's answer could not be handled");
      },
    });
    make(t, cardsDone("a#1"));
    t.log.append(merged("a#1"));
    await t.settle();
    fail = false;
    await t.watches.tick();
    await t.watches.tick();
    expect(t.woken).toHaveLength(1);
    expect(undelivered(t)).toEqual([]);
  });

  it("is sent again when the chat never took it, and is not mistaken for an older turn with the same words", async () => {
    let fail = false;
    const t = boot(file(), [card("a#1")], undefined, {
      wake: async () => {
        if (fail) throw new Error("no chat");
      },
    });
    // An earlier watch said the same words in the same chat.
    make(t, { type: "card_status", card: "a#1", status: "blocked" });
    t.log.append(status("a#1", "ready", "blocked"));
    await t.settle();
    expect(t.woken).toHaveLength(1);
    t.clock.now = new Date("2026-01-01T01:00:00Z");
    t.log.append(status("a#1", "blocked", "ready"));
    await t.settle();
    fail = true;
    make(t, { type: "card_status", card: "a#1", status: "blocked" });
    t.log.append(status("a#1", "ready", "blocked"));
    await t.settle();
    expect(t.woken).toHaveLength(1);
    fail = false;
    t.clock.now = new Date("2026-01-01T01:01:00Z");
    await t.watches.tick();
    expect(t.woken).toHaveLength(2);
  });

  it("is sent again when the turn ended with nothing recorded in the chat, in the same heart and after a restart", async () => {
    const f = file();
    const a = boot(f, [card("a#1")], undefined, { wake: async () => "unrecorded" });
    make(a, cardsDone("a#1"));
    a.log.append(merged("a#1"));
    await a.settle();
    await a.watches.tick();
    // The turn resolved, but the chat holds no message of it: nobody was told, and the watch is still owed.
    expect(a.db.all("SELECT text FROM test_chat")).toEqual([]);
    expect(undelivered(a)).toHaveLength(1);
    expect(a.warned.at(-1)).toContain("did not take the turn");
    a.watches.stop();
    a.consumers.stop();
    a.db.close();
    running.length = 0;
    const b = boot(f, [card("a#1")]);
    await b.watches.tick();
    await b.watches.tick();
    expect(b.woken).toHaveLength(1);
    expect(undelivered(b)).toEqual([]);
  });

  it("stays undelivered while the chat's quota pause holds its turn, and is delivered once the pause sent it", async () => {
    let where: "waiting" | "sent" | "lost" = "waiting";
    const t = boot(file(), [card("a#1")], undefined, { quota: () => true, paused: () => where });
    make(t, cardsDone("a#1"));
    t.log.append(merged("a#1"));
    await t.settle();
    // However long the quota takes, the turn is the pause's: no second message, no failure, nothing given up.
    for (let i = 0; i < 3; i++) {
      t.clock.now = new Date(t.clock.now.getTime() + DELIVERY_GIVE_UP_MS);
      await t.watches.tick();
    }
    expect(undelivered(t)).toHaveLength(1);
    expect(t.db.all("SELECT text FROM test_chat")).toHaveLength(1);
    expect(t.warned).toEqual([]);
    where = "sent";
    await t.watches.tick();
    expect(undelivered(t)).toEqual([]);
    expect(t.db.all("SELECT text FROM test_chat")).toHaveLength(1);
  });

  it("is sent anew when the quota pause that held its turn dropped it unsent", async () => {
    let refuse = true;
    let where: "waiting" | "sent" | "lost" = "waiting";
    const t = boot(file(), [card("a#1")], undefined, { quota: () => refuse, paused: () => where });
    make(t, cardsDone("a#1"));
    t.log.append(merged("a#1"));
    await t.settle();
    await t.watches.tick();
    expect(t.woken).toEqual([]);
    // The chat was archived before its pause sent anything: the pause is dropped, and no head was ever told.
    where = "lost";
    refuse = false;
    t.clock.now = new Date(t.clock.now.getTime() + 60_000);
    await t.watches.tick();
    expect(t.woken).toHaveLength(1);
    expect(undelivered(t)).toEqual([]);
    await t.watches.tick();
    expect(t.woken).toHaveLength(1);
  });

  it("sends anew a turn the heart stopped on between marking it refused and the chat keeping it", async () => {
    const f = file();
    const a = boot(f, [card("a#1")], undefined, { quota: () => true });
    make(a, cardsDone("a#1"));
    a.log.append(merged("a#1"));
    await a.settle();
    a.watches.stop();
    a.consumers.stop();
    a.db.close();
    running.length = 0;
    // The mark is on the row, and the chat's pause never got the turn.
    const b = boot(f, [card("a#1")], undefined, { paused: () => "lost" });
    await b.watches.tick();
    await b.watches.tick();
    expect(b.woken).toHaveLength(1);
    expect(undelivered(b)).toEqual([]);
  });

  it("does not count a chat busy with its own quota pause as a failed delivery", async () => {
    let busy = true;
    const t = boot(file(), [card("a#1")], undefined, { wake: async () => (busy ? "busy" : undefined) });
    make(t, cardsDone("a#1"));
    t.log.append(merged("a#1"));
    await t.settle();
    for (let i = 0; i < 50; i++) {
      t.clock.now = new Date(t.clock.now.getTime() + DELIVERY_RETRY_GAP_MS / 2);
      await t.watches.tick();
    }
    expect(undelivered(t)).toHaveLength(1);
    expect(t.warned).toEqual([]);
    expect(t.db.all("SELECT text FROM test_chat")).toEqual([]);
    busy = false;
    await t.watches.tick();
    expect(t.woken).toHaveLength(1);
    expect(undelivered(t)).toEqual([]);
  });

  it("stores a registration that is already true as fired in one write, never active first", async () => {
    const t = boot(file(), [card("a#1", "done"), card("a#2", "blocked")]);
    const run = vi.spyOn(t.db, "run");
    const one = make(t, cardsDone("a#1"), { title: "one" });
    const two = make(t, { type: "card_status", card: "a#2", status: "blocked" }, { title: "two" });
    const goal = make(t, cardsDone("a#1"), { goal: true, title: "g" });
    const writes = run.mock.calls.map(([sql]) => String(sql)).filter((sql) => sql.includes("watches"));
    // Three inserts and nothing else: no row was ever stored active, waiting for a second write to fire it.
    expect(writes).toHaveLength(3);
    for (const sql of writes) expect(sql).toContain("INSERT INTO watches");
    for (const id of [one.id, two.id, goal.id]) expect(stateOf(t, id)).toBe("fired");
    await t.settle();
    expect(t.woken).toHaveLength(2);
    expect(t.said).toEqual(['Goal "g" done in 0 s.']);
  });

  it("shows the live clients a goal's line and an expiry line only once each is committed", async () => {
    let fail = true;
    const t = boot(file(), [card("a#1"), card("a#2")], undefined, {
      say: () => {
        // The line is written, and the transaction fails before it commits.
        if (fail) throw new Error("the transaction failed");
      },
    });
    make(t, cardsDone("a#1"), { goal: true, title: "g" });
    make(t, cardsDone("a#2"), { minutes: 1, title: "e" });
    t.log.append(merged("a#1"));
    await t.settle();
    t.clock.now = new Date("2026-01-01T00:02:00Z");
    t.watches.sweep();
    await t.settle();
    // Nothing committed, so no client was told: the retry cannot show a second line.
    expect(t.shown).toEqual([]);
    fail = false;
    await t.watches.tick();
    await t.watches.tick();
    expect(t.shown.sort()).toEqual(['Goal "g" done in 0 s.', 'Watch "e" expired before its condition held.']);
  });

  it("keeps a line that is committed when telling the live clients fails, and writes no second one", async () => {
    const t = boot(file(), [card("a#1")], undefined, {
      tell: () => {
        throw new Error("the socket hub failed");
      },
    });
    make(t, cardsDone("a#1"), { goal: true, title: "g" });
    t.log.append(merged("a#1"));
    await t.settle();
    await t.watches.tick();
    expect(t.said).toHaveLength(1);
    expect(undelivered(t)).toEqual([]);
  });

  it("speaks to no chat before the heart has its sessions back after a restart", async () => {
    let back: () => void = () => {};
    const ready = new Promise<void>((r) => {
      back = r;
    });
    const t = boot(file(), [card("a#1"), card("a#2")], undefined, { ready: () => ready });
    make(t, cardsDone("a#1"));
    make(t, cardsDone("a#2"), { goal: true, title: "g" });
    t.log.append(merged("a#1"));
    t.log.append(merged("a#2"));
    await t.consumers.idle();
    await new Promise((r) => setTimeout(r, 20));
    expect(t.woken).toEqual([]);
    expect(t.said).toEqual([]);
    back();
    await t.settle();
    expect(t.woken).toHaveLength(1);
    expect(t.said).toHaveLength(1);
  });
});

describe("a goal's progress through board listings", () => {
  const listed = (): NewEvent => ({
    kind: "board.listed",
    project: "",
    card: null,
    actor: "heart",
    data: { project: "app" },
  });

  it("counts a card a listing brings back done with no event of its own, and ends the goal", async () => {
    const cards = [card("a#1"), card("a#2", "merging")];
    const t = boot(file(), cards);
    make(t, cardsDone("a#1", "a#2"), { goal: true, title: "g" });
    t.log.append(merged("a#2"));
    await t.settle();
    expect(t.said).toEqual([]);
    // The issue left the listing and came back closed as completed: the cache says done, and no event said so.
    cards[0] = card("a#1", "done");
    t.log.append(listed());
    await t.settle();
    expect(t.said).toHaveLength(1);
    expect(t.watches.list("app")).toEqual([]);
  });

  it("drops a card that comes back inside a new run with no event of its own", async () => {
    const cards = [card("a#1", "done"), card("a#2")];
    const t = boot(file(), cards);
    make(t, cardsDone("a#1", "a#2"), { goal: true, title: "g" });
    cards[0] = card("a#1", "in_progress");
    t.log.append(listed());
    await t.settle();
    expect(t.watches.list("app")[0]?.items.find((i) => i.card === "a#1")?.status).toBe("in_progress");
    t.log.append(merged("a#2"));
    await t.settle();
    expect(t.said).toEqual([]);
    t.log.append(merged("a#1"));
    await t.settle();
    expect(t.said).toHaveLength(1);
  });

  it("drops a card the board no longer holds, and counts it again when it is back done", async () => {
    const cards = [card("a#1", "done"), card("a#2", "merging")];
    const t = boot(file(), cards);
    make(t, cardsDone("a#1", "a#2"), { goal: true, title: "g" });
    const gone = cards.shift();
    t.log.append(listed());
    await t.settle();
    t.log.append(merged("a#2"));
    await t.settle();
    expect(t.said).toEqual([]);
    if (gone) cards.unshift(gone);
    t.log.append(listed());
    await t.settle();
    expect(t.said).toHaveLength(1);
  });

  it("does not let a listing read late take back a merge that ended the goal before a card was reopened", async () => {
    const cards = [card("a#1", "review"), card("a#2", "review")];
    const t = boot(file(), cards, undefined, { lazy: true });
    make(t, cardsDone("a#1", "a#2"), { goal: true, title: "g" });
    // All of this is recorded while the consumer is down; the board is read only as it is at the end.
    t.log.append(merged("a#1"));
    t.log.append(listed());
    t.log.append(merged("a#2"));
    t.log.append(status("a#1", "done", "ready"));
    cards[0] = card("a#1", "ready");
    cards[1] = card("a#2", "done");
    t.read();
    await t.settle();
    // The goal ended when a#2 merged: the old listing did not read a#1 as it is today.
    expect(t.said).toHaveLength(1);
  });

  it("leaves a listing read late to the project's later listing", async () => {
    const cards = [card("a#1", "done"), card("a#2", "review")];
    const t = boot(file(), cards, undefined, { lazy: true });
    make(t, cardsDone("a#1", "a#2"), { goal: true, title: "g" });
    t.log.append(listed());
    t.log.append(merged("a#2"));
    // After the goal ended a#1 came back open, with no event of its own: only the last listing saw that.
    cards[0] = card("a#1", "ready");
    t.log.append(listed());
    t.read();
    await t.settle();
    expect(t.said).toHaveLength(1);
  });
});

describe("a goal's checklist of cards that cannot start", () => {
  const items = (ids: string[], cards: Card[], met: Array<[string, string | null]> = []) =>
    goalItems(ids, cards, new Map(met)).map((i) => [i.card, i.waiting]);

  it("puts a card a bite deferred after the card it waits for, with that card as its reason, not its queue place", () => {
    const cards = [
      // The bite queue lists the consumer first: it was bitten while its dependency was still open.
      card("a#1", "ready", { dependsOn: ["a#2"], startQueue: { position: 1, reason: "bite" } }),
      card("a#2", "ready", { startQueue: { position: 2, reason: "normal · unblocks 1 card" } }),
      card("a#3", "ready", { consumes: ["api"], startQueue: { position: 3, reason: "bite" } }),
      card("a#4", "in_progress", { produces: ["api"] }),
    ];
    expect(items(["a#1", "a#2", "a#3", "a#4"], cards)).toEqual([
      ["a#4", null],
      ["a#2", "place 2 in the start queue (normal · unblocks 1 card)"],
      ["a#1", "waits for a#2 (ready)"],
      ["a#3", "waits for contract api (produced by an unfinished card)"],
    ]);
  });

  it("orders a card the board shows done with no time by the time its own event recorded", () => {
    const cards = [
      card("a#1", "done"),
      card("a#2", "done", { doneAt: "2026-01-01T02:00:00Z" }),
      card("a#3", "done", { doneAt: "2026-01-01T04:00:00Z" }),
    ];
    expect(items(["a#1", "a#2", "a#3"], cards, [["a#1", "2026-01-01T03:00:00Z"]]).map((x) => x[0])).toEqual([
      "a#2",
      "a#1",
      "a#3",
    ]);
  });

  it("says why the scheduler skips a Ready card whose contract no card produces, after the cards that can start", () => {
    const cards = [
      card("a#1", "ready", { consumes: ["ghost"], startQueue: { position: 1, reason: "normal" } }),
      card("a#2", "ready", { startQueue: { position: 2, reason: "normal" } }),
    ];
    expect(items(["a#1", "a#2"], cards)).toEqual([
      ["a#2", "place 2 in the start queue (normal)"],
      [
        "a#1",
        "it consumes ghost, which no unfinished or done card produces: fix its consumes with update_card",
      ],
    ]);
  });
});

describe("what a listing and the timer tell with no event of the card's own", () => {
  const listed = (): NewEvent => ({
    kind: "board.listed",
    project: "",
    card: null,
    actor: "heart",
    data: { project: "app" },
  });

  it("fires a status watch when a listing shows the card in the awaited status with no event of its own", async () => {
    const cards = [card("a#1", "review")];
    const t = boot(file(), cards);
    make(t, { type: "card_status", card: "a#1", status: "done" });
    t.log.append(listed());
    await t.settle();
    expect(t.woken).toEqual([]);
    // The issue was closed as completed on GitHub: the listing cached it done, and recorded no status change.
    cards[0] = card("a#1", "done");
    t.log.append(listed());
    await t.settle();
    expect(t.woken).toEqual(['Watch "w" fired: a#1 is done.']);
  });

  it("leaves a status watch's listing read late to the card's later event and to a later listing", async () => {
    const cards = [card("a#1", "review")];
    const t = boot(file(), cards, undefined, { lazy: true });
    make(t, { type: "card_status", card: "a#1", status: "blocked" });
    // Read late, both listings see today's cache (blocked): the first is followed by the card's own move away.
    t.log.append(listed());
    t.log.append(status("a#1", "review", "ready"));
    cards[0] = card("a#1", "ready");
    t.log.append(listed());
    t.log.append(listed());
    cards[0] = card("a#1", "blocked");
    t.read();
    await t.settle();
    // Only the last listing is the one the cache answers for.
    expect(t.woken).toHaveLength(1);
  });

  it("sends the list again once a goal's line is in the chat, when the line had to wait", async () => {
    let back: () => void = () => {};
    const ready = new Promise<void>((r) => {
      back = r;
    });
    const sent: number[] = [];
    const t: ReturnType<typeof boot> = boot(file(), [card("a#1")], undefined, {
      ready: () => ready,
      tell: () => void sent.push(t.published.length),
    });
    make(t, cardsDone("a#1"), { goal: true, title: "g" });
    t.log.append(merged("a#1"));
    await t.consumers.idle();
    // The list that drops the goal leaves first: the line waits for the heart's sessions.
    await vi.waitFor(() => expect(t.published.at(-1)).toEqual([]));
    expect(t.shown).toEqual([]);
    back();
    await t.settle();
    expect(t.shown).toHaveLength(1);
    // A chat that was still reading its messages asks for them on a list: one comes after the line.
    expect(t.published.length).toBeGreaterThan(sent[0] ?? Number.POSITIVE_INFINITY);
    expect(t.published.at(-1)).toEqual([]);
  });

  it("keeps sending a project its empty list from the timer for a while after its last goal ended", async () => {
    const t = boot(file(), [card("a#1")]);
    make(t, cardsDone("a#1"), { goal: true, title: "g" });
    t.log.append(merged("a#1"));
    await t.settle();
    // A chat that read the goal a moment before it ended, and listened only afterwards, missed that list.
    const before = t.published.length;
    await t.watches.tick();
    expect(t.published.length).toBe(before + 1);
    expect(t.published.at(-1)).toEqual([]);
    expect(t.publishedTo.at(-1)).toBe("app");
    t.clock.now = new Date(t.clock.now.getTime() + RECENT_END_MS + 1000);
    await t.watches.tick();
    expect(t.published.length).toBe(before + 1);
  });
});

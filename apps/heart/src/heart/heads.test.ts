import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Card, type Watch } from "@boros/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { git, newCard, replaceHeart, setup, stopHeart } from "../../test/heart-setup";
import { Heart } from "../heart";
import { QueueStore } from "../queue/store";
import type { FakeScript } from "../runtimes/fake";
import { WATCHES_CONSUMER } from "../watches/watches";

afterEach(stopHeart);

/** A heart whose project has an origin that moved after the checkout was made. */
function movedOrigin() {
  const heard: string[] = [];
  const seen: boolean[] = [];
  const env = setup({
    respond: (opts, text) => {
      heard.push(text);
      seen.push(existsSync(join(opts.cwd, "new.txt")));
      return "ok";
    },
  });
  const origin = join(env.root, "origin.git");
  git(env.root, "init", "-q", "--bare", "-b", "main", origin);
  git(env.code, "remote", "add", "origin", origin);
  git(env.code, "push", "-qu", "origin", "main");
  const other = join(env.root, "other");
  git(env.root, "clone", "-q", origin, other);
  writeFileSync(join(other, "new.txt"), "new\n");
  git(other, "add", "-A");
  git(other, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "new file");
  git(other, "push", "-q", "origin", "main");
  return { ...env, heard, seen };
}

const FACT = "Checkouts boros left untouched";

describe("the checkout a head reads (FIX-212)", () => {
  it("holds origin's new file on the turn after main moved", async () => {
    const t = movedOrigin();
    await t.heart.chat(t.heart.head("app").id, "look");
    expect(t.seen).toEqual([true]);
    expect(t.heard[0]).not.toContain(FACT);
  });

  it("is brought up to date before a turn the heart starts", async () => {
    const t = movedOrigin();
    await t.heart.headTurn(t.heart.head("app"), "look", "heart");
    expect(t.seen).toEqual([true]);
  });

  it("is brought up to date for the global head too", async () => {
    const t = movedOrigin();
    await t.heart.chat(t.heart.head(null).id, "look");
    expect(existsSync(join(t.code, "new.txt"))).toBe(true);
  });

  it("is left untouched with local changes, and the head is told once", async () => {
    const t = movedOrigin();
    writeFileSync(join(t.code, "README.md"), "mine\n");
    const before = git(t.code, "rev-parse", "HEAD");
    const head = t.heart.head("app");
    await t.heart.chat(head.id, "look");
    await t.heart.chat(head.id, "again");

    expect(git(t.code, "rev-parse", "HEAD")).toBe(before);
    expect(readFileSync(join(t.code, "README.md"), "utf8")).toBe("mine\n");
    expect(t.heard[0]).toContain(FACT);
    expect(t.heard[0]).toContain("it has uncommitted changes; 1 commit behind origin/main");
    expect(t.heard[1]).not.toContain(FACT);
  });

  it("is left on another branch, and the head is told once", async () => {
    const t = movedOrigin();
    git(t.code, "switch", "-qc", "mine");
    const head = t.heart.head("app");
    await t.heart.chat(head.id, "look");
    await t.heart.chat(head.id, "again");

    expect(git(t.code, "branch", "--show-current").trim()).toBe("mine");
    expect(t.seen).toEqual([false, false]);
    expect(t.heard[0]).toContain("it is on mine, not main; 1 commit behind origin/main");
    expect(t.heard[1]).not.toContain(FACT);
  });
});

describe("a watch a head registers (boros#797)", () => {
  /**
   * A heart whose project holds `cards`, with every head turn and every list sent to the chats recorded. Its fake
   * head makes the tool call a chat message asks for (`call <tool> <json>`), as a head does mid-turn.
   */
  async function watching(
    cards: Array<[string, Partial<Card>]>,
    script: FakeScript = {},
    extra: { now?: () => Date } = {},
  ) {
    const heard: string[] = [];
    const t = setup(
      {
        inspect: (opts, text, turn) => {
          const asked = /call (\w+) (\{.*\})$/s.exec(text);
          return asked?.[1] && asked[2]
            ? [{ tool: asked[1], input: JSON.parse(asked[2]) }]
            : script.inspect?.(opts, text, turn);
        },
        ...script,
        respond: (_opts, text) => {
          heard.push(text);
          return "ok";
        },
      },
      undefined,
      extra,
    );
    const project = t.heart.projects.get("app");
    for (const [id, over] of cards)
      await t.backend.createCard(
        project,
        Card.parse({ ...newCard(id), project: "app", createdAt: "2026-12-01T00:00:00Z", ...over }),
      );
    await t.heart.cards(project);
    await t.heart.eventConsumers.idle();
    const published: Watch[][] = [];
    t.heart.hub.subscribe("*", (m) => {
      if (m.type === "watches.updated") published.push(m.watches);
    });
    const head = t.heart.head("app");
    const tool = (name: string, session = head.id) => {
      const found = t.heart.sessionTools("app", { id: session, kind: "head" }).find((x) => x.name === name);
      if (!found) throw new Error(`no tool ${name}`);
      return found;
    };
    /** Writes to the head's chat; the head answers with the tool call, whose result is returned. */
    const ask = async (name: string, input: unknown, heart: Heart = t.heart): Promise<string> => {
      const before = t.fake.inspections.length;
      await heart.chat(head.id, `call ${name} ${JSON.stringify(input)}`);
      await vi.waitFor(() => expect(t.fake.inspections.length).toBeGreaterThan(before));
      return t.fake.inspections.at(-1)?.output ?? "";
    };
    const merged = (card: string, heart: Heart = t.heart) =>
      heart.events.append({ kind: "card.merged", project: "app", card, actor: "heart", data: { pr: 1 } });
    /** A merge as the runner records it: the merge, then the card done on the board. */
    const merge = async (card: string, heart: Heart = t.heart): Promise<void> => {
      merged(card, heart);
      const cached = heart.cachedCard("app", card);
      if (!cached) throw new Error(`no card ${card}`);
      await heart.setCardStatus(project, cached, "done");
    };
    const settle = async (heart: Heart = t.heart) => {
      await heart.eventConsumers.idle();
      await heart.watches.settled();
    };
    /** The same database and runtime under a new heart: a restart. */
    const restart = async (): Promise<Heart> => {
      stopHeart();
      const h = new Heart({ ...t.heart.d });
      replaceHeart(h);
      await h.cards(project);
      return h;
    };
    const lines = (session: string) =>
      t.heart.d.db
        .all<{ text: string }>(
          "SELECT text FROM messages WHERE session_id = ? AND role = 'system' ORDER BY at",
          session,
        )
        .map((m) => m.text);
    const checklist = () =>
      t.heart.watches.list("app")[0]?.items.map((i) => [i.card, i.status, i.waiting]) ?? [];
    const idOf = (said: string): string => /id ([\w-]+)/.exec(said)?.[1] ?? "";
    return {
      t,
      project,
      heard,
      published,
      head,
      tool,
      ask,
      merged,
      merge,
      settle,
      restart,
      lines,
      checklist,
      idOf,
    };
  }

  it("wakes the chat with exactly one turn when the third card merges, and none while it waits", async () => {
    const w = await watching([
      ["APP-1", { status: "review" }],
      ["APP-2", { status: "review" }],
      ["APP-3", { status: "review" }],
    ]);
    // The head registers the watch itself, by a tool call in its chat turn.
    expect(
      await w.ask("boros_watch", {
        title: "all three",
        condition: { type: "cards_done", cards: ["APP-1", "APP-2", "APP-3"] },
      }),
    ).toContain('Watching "all three"');
    const fired = () => w.heard.filter((text) => text.includes('Watch "all three" fired'));
    await w.merge("APP-1");
    await w.merge("APP-2");
    await w.settle();
    await w.t.heart.watches.tick();
    expect(fired()).toEqual([]);
    await w.merge("APP-3");
    await w.settle();
    await vi.waitFor(() => expect(fired()).toHaveLength(1));
    expect(fired()[0]).toContain("cards APP-1, APP-2, APP-3 are done");
    // Later events and the timer add nothing: the one turn is all the chat gets.
    w.merged("APP-3");
    await w.settle();
    await w.t.heart.watches.tick();
    expect(fired()).toHaveLength(1);
    expect(w.t.heart.watches.list("app")).toEqual([]);
  });

  it("survives a restart, expires at its time, is cancelled from the chat, and refuses an unknown condition with the valid ones", async () => {
    let now = new Date("2026-12-20T10:00:00Z");
    const w = await watching(
      [
        ["APP-1", { status: "review" }],
        ["APP-2", { status: "review" }],
        ["APP-3", { status: "review" }],
      ],
      {},
      { now: () => now },
    );
    const refused = await w.ask("boros_watch", { title: "x", condition: { type: "tuesday" } });
    for (const valid of ["cards_done", "card_status", "quota_reset"]) expect(refused).toContain(valid);
    expect(w.t.heart.watches.list("app")).toEqual([]);
    const done = (card: string) => ({ type: "cards_done", cards: [card] });
    const keep = w.idOf(await w.ask("boros_watch", { title: "keep", condition: done("APP-1") }));
    const soon = w.idOf(await w.ask("boros_watch", { title: "soon", condition: done("APP-2"), minutes: 5 }));
    const drop = w.idOf(await w.ask("boros_watch", { title: "drop", condition: done("APP-3") }));

    const h = await w.restart();
    await w.settle(h);
    expect(
      h.watches
        .list("app")
        .map((x) => x.id)
        .sort(),
    ).toEqual([keep, soon, drop].sort());

    expect(await w.ask("boros_watch_cancel", { id: drop }, h)).toBe(`Cancelled ${drop}.`);
    expect(await w.ask("boros_watch_cancel", { id: drop }, h)).toBe(`${drop} was already cancelled.`);

    await w.settle(h);
    now = new Date("2026-12-20T10:06:00Z");
    await h.watches.tick();
    expect(w.lines(w.head.id)).toContain('Watch "soon" expired before its condition held.');
    expect(h.watches.list("app").map((x) => x.id)).toEqual([keep]);

    for (const card of ["APP-3", "APP-2", "APP-1"]) await w.merge(card, h);
    await w.settle(h);
    const fired = (title: string) => w.heard.filter((text) => text.includes(`Watch "${title}" fired`));
    await vi.waitFor(() => expect(fired("keep")).toHaveLength(1));
    await h.watches.tick();
    expect(fired("keep")).toHaveLength(1);
    expect(fired("soon")).toEqual([]);
    expect(fired("drop")).toEqual([]);
    expect(h.watches.list("app")).toEqual([]);
  });

  it("shows a pinned goal's cards in run order with state and wait reason, updates from events and ends with one line saying how long it took", async () => {
    let now = new Date("2026-12-20T10:00:00Z");
    const w = await watching(
      [
        ["APP-1", { status: "ready", dependsOn: ["APP-2"] }],
        ["APP-2", { status: "ready" }],
        ["APP-3", { status: "review" }],
      ],
      {},
      { now: () => now },
    );
    expect(await w.ask("boros_goal", { title: "ship", cards: ["APP-1", "APP-2", "APP-3"] })).toContain(
      "pinned",
    );
    await w.settle();
    const shown = () => w.published.at(-1)?.[0]?.items.map((i) => [i.card, i.status, i.waiting]);
    expect(shown()).toEqual([
      ["APP-3", "review", null],
      ["APP-2", "ready", "place 1 in the start queue (normal · unblocks 1 card)"],
      ["APP-1", "ready", "waits for APP-2 (ready)"],
    ]);
    await w.merge("APP-3");
    await w.settle();
    expect(shown()?.[0]).toEqual(["APP-3", "done", null]);
    now = new Date("2026-12-20T12:05:00Z");
    await w.merge("APP-2");
    await w.settle();
    // The card that waited for APP-2 no longer does, and the two finished cards lead in the order they finished.
    expect(shown()?.map((i) => i[0])).toEqual(["APP-3", "APP-2", "APP-1"]);
    expect(shown()?.[2]?.[2] ?? "").not.toContain("waits for");
    await w.merge("APP-1");
    await w.settle();
    await w.t.heart.watches.tick();
    expect(w.lines(w.head.id).filter((l) => l.startsWith('Goal "ship" done'))).toEqual([
      'Goal "ship" done in 2 h 5 min.',
    ]);
    expect(w.published.at(-1)).toEqual([]);
    // A goal never wakes its head: the line is all there is.
    expect(w.heard.filter((text) => text.includes('"ship" done'))).toEqual([]);
  });

  it("evaluates a watch and a goal in the one watches consumer of the event log, with no model call while they wait", async () => {
    const w = await watching([
      ["APP-1", { status: "review" }],
      ["APP-2", { status: "review" }],
    ]);
    await w.ask("boros_watch", { title: "one", condition: { type: "cards_done", cards: ["APP-1"] } });
    await w.ask("boros_goal", { title: "two", cards: ["APP-2"] });
    await w.settle();
    const turns = w.heard.length;
    const sessions = w.t.fake.sessions.length;
    const lastSeq = (h: Heart) => h.d.db.get<{ s: number }>("SELECT MAX(seq) AS s FROM events")?.s ?? 0;

    // With the consumers stopped the events are only recorded: nothing else in the heart evaluates either of them,
    // not even their own timer.
    w.t.heart.eventConsumers.stop();
    w.merged("APP-1");
    w.merged("APP-2");
    await w.t.heart.watches.tick();
    expect(w.t.heart.watches.list("app").map((x) => x.title)).toEqual(["one", "two"]);
    expect(w.heard.length).toBe(turns);
    expect(w.t.fake.sessions.length).toBe(sessions);

    // A heart whose consumers run reads them from the watches consumer's cursor: both end from that one reader.
    const h = await w.restart();
    await w.settle(h);
    expect(h.eventConsumers.cursor(WATCHES_CONSUMER)).toBe(lastSeq(h));
    expect(h.watches.list("app")).toEqual([]);
    expect(w.lines(w.head.id).filter((l) => l.startsWith('Goal "two" done in '))).toHaveLength(1);
    await vi.waitFor(() =>
      expect(w.heard.filter((text) => text.includes('Watch "one" fired'))).toHaveLength(1),
    );
    // The watch's one turn is the only model call of the whole wait; the goal caused none.
    expect(w.heard.length).toBe(turns + 1);
  });

  it("does not run again a watch call the turn already made when another AI carries the turn on", async () => {
    const w = await watching([["APP-1", { status: "done" }]]);
    const input = { title: "one", condition: { type: "cards_done", cards: ["APP-1"] } };
    const turn = vi.spyOn(w.t.heart.sessions, "turnKey").mockReturnValue({ key: 7, carried: false });
    const first = await w.tool("boros_watch").handler(input);
    // The card is already done: the watch fired as it was registered, and the head is told so.
    expect(first).toContain('Watch "one" fired at once');
    // The same turn, now on the AI the quota fail-over moved it to.
    turn.mockReturnValue({ key: 7, carried: true });
    const again = await w.tool("boros_watch").handler(input);
    expect(again).toContain("Not run again");
    expect(again).toContain(first);
    expect(w.t.heart.d.db.all("SELECT id FROM watches")).toHaveLength(1);
  });

  it("evaluates a pinned goal in the heart's own consumer, with no head turn, and ends it with one line", async () => {
    const w = await watching([
      ["APP-1", { status: "ready", dependsOn: ["APP-2"] }],
      ["APP-2", { status: "ready" }],
      ["APP-3", { status: "review" }],
    ]);
    const turns = w.heard.length;
    expect(
      await w.tool("boros_goal").handler({ title: "ship", cards: ["APP-1", "APP-2", "APP-3"] }),
    ).toContain("pinned");
    await w.settle();
    expect(w.published.at(-1)?.[0]?.items.map((i) => i.card)).toEqual(["APP-3", "APP-2", "APP-1"]);
    w.merged("APP-3");
    await w.settle();
    expect(w.published.at(-1)?.[0]?.items[0]).toMatchObject({ card: "APP-3", status: "done", waiting: null });
    w.merged("APP-2");
    w.merged("APP-1");
    await w.settle();
    expect(w.lines(w.head.id).filter((l) => l.startsWith('Goal "ship" done in '))).toHaveLength(1);
    expect(w.published.at(-1)).toEqual([]);
    expect(w.heard.length).toBe(turns);
  });

  it("shows a goal's cards in the board's run order, each with the scheduler's own wait reason", async () => {
    const w = await watching([
      ["APP-1", { status: "ready", dependsOn: ["APP-2"] }],
      ["APP-2", { status: "ready" }],
      ["APP-3", { status: "review" }],
      ["APP-4", { status: "ready", priority: "high" }],
    ]);
    await w.tool("boros_goal").handler({ title: "ship", cards: ["APP-1", "APP-2", "APP-3", "APP-4"] });
    // Running first, then the start queue's order (the high card ahead), then the card that waits for another.
    expect(w.checklist()).toEqual([
      ["APP-3", "review", null],
      ["APP-4", "ready", "place 1 in the start queue (high)"],
      ["APP-2", "ready", "place 2 in the start queue (normal · unblocks 1 card)"],
      ["APP-1", "ready", "waits for APP-2 (ready)"],
    ]);
    // A hold of the scheduler (the eat is paused) is why the queued cards wait, not their place.
    await w.t.heart.command("app", "bask");
    const hold = "the eat is paused (bask): bite a card or eat again to start them";
    expect(w.checklist().slice(1)).toEqual([
      ["APP-4", "ready", hold],
      ["APP-2", "ready", hold],
      ["APP-1", "ready", "waits for APP-2 (ready)"],
    ]);
  });

  it("tells each card of a goal its own hold, and lets one start from its dependency in the merge queue", async () => {
    const w = await watching([
      ["APP-1", { status: "ready", dependsOn: ["APP-3"] }],
      ["APP-2", { status: "ready" }],
      ["APP-3", { status: "merging" }],
      ["APP-4", { status: "ready", priority: "high" }],
    ]);
    await w.tool("boros_goal").handler({ title: "ship", cards: ["APP-1", "APP-2", "APP-3", "APP-4"] });
    expect(w.checklist()).toEqual([
      ["APP-3", "merging", null],
      ["APP-4", "ready", "place 1 in the start queue (high)"],
      ["APP-2", "ready", "place 2 in the start queue (normal)"],
      ["APP-1", "ready", "waits for APP-3 (merging)"],
    ]);
    // The first queued card is being edited: that is its hold alone, though the board shows it for the column.
    w.t.heart.editing.add("app/APP-4");
    const board = w.t.heart.boardViewOf(w.project, w.t.heart.cachedCards("app"));
    expect(board.find((c) => c.id === "APP-2")?.startHold).toBe("it is being edited");
    expect(w.checklist().slice(1, 3)).toEqual([
      ["APP-4", "ready", "it is being edited"],
      ["APP-2", "ready", "place 2 in the start queue (normal)"],
    ]);
    w.t.heart.editing.delete("app/APP-4");
    // APP-3 waits in the merge queue: APP-1, whose one open dependency it is, starts from its branch.
    new QueueStore(w.t.heart.d.db).put({
      project: "app",
      card: "APP-3",
      title: "APP-3",
      repo: "web",
      risk: "low",
      seq: 1,
      joinedAt: "2026-12-08T09:00:00.000Z",
      critical: false,
      dependsOn: [],
      files: [],
      diffSize: 0,
      pr: null,
      state: "queued",
      note: "",
    });
    const mine = w.checklist().find(([id]) => id === "APP-1");
    expect(mine?.[2]).toMatch(/^place \d in the start queue/);
  });

  it("refreshes a goal on a board listing from the cache, without listing the board again", async () => {
    const w = await watching([["APP-1", { status: "ready" }]]);
    await w.tool("boros_goal").handler({ title: "ship", cards: ["APP-1"] });
    await w.settle();
    const listings = () =>
      w.t.heart.d.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM events WHERE kind = 'board.listed'")?.n ??
      0;
    // The reconcile is always due: a goal that listed the board to refresh would record a listing for each listing.
    vi.spyOn(w.t.heart.reconciler, "due").mockReturnValue(true);
    const refresh = vi.spyOn(w.t.heart.reconciler, "refresh");
    const before = { listings: listings(), published: w.published.length };
    w.t.heart.boardListed("app");
    await vi.waitFor(() => expect(w.published.length).toBeGreaterThan(before.published));
    await w.t.heart.watches.tick();
    await w.settle();
    expect(refresh).not.toHaveBeenCalled();
    expect(listings()).toBe(before.listings + 1);
  });

  it("registers and cancels a watch through the chat's own tool calls, and then never wakes it", async () => {
    const w = await watching([["APP-1", { status: "review" }]], {
      inspect: (_opts, text) => {
        if (text === "please watch APP-1")
          return [
            {
              tool: "boros_watch",
              input: { title: "one", condition: { type: "cards_done", cards: ["APP-1"] } },
            },
          ];
        const id = /^please cancel (.+)$/.exec(text)?.[1];
        return id ? [{ tool: "boros_watch_cancel", input: { id } }] : undefined;
      },
    });
    const calls = () => w.t.fake.inspections.map((i) => i.output);
    await w.t.heart.chat(w.head.id, "please watch APP-1");
    await vi.waitFor(() => expect(calls().at(-1)).toContain('Watching "one"'));
    const id = /id ([\w-]+)/.exec(calls().at(-1) ?? "")?.[1] ?? "";
    expect(w.t.heart.watches.list("app").map((x) => x.id)).toEqual([id]);
    await w.t.heart.chat(w.head.id, `please cancel ${id}`);
    await vi.waitFor(() => expect(calls().at(-1)).toBe(`Cancelled ${id}.`));
    expect(w.t.heart.watches.list("app")).toEqual([]);
    const turns = w.heard.length;
    w.merged("APP-1");
    await w.settle();
    await w.t.heart.watches.tick();
    expect(w.heard.length).toBe(turns);
    expect(w.heard.some((text) => text.includes("fired"))).toBe(false);
  });

  it("wakes the project's Boros Head, created anew, when the watch's chat was archived and none is left", async () => {
    const w = await watching([["APP-1", { status: "review" }]]);
    await w
      .tool("boros_watch")
      .handler({ title: "one", condition: { type: "cards_done", cards: ["APP-1"] } });
    w.t.heart.archiveChat(w.head.id);
    expect(w.t.heart.borosHeadId("app")).toBeUndefined();
    w.merged("APP-1");
    await w.settle();
    await vi.waitFor(() =>
      expect(w.heard.filter((text) => text.includes('Watch "one" fired'))).toHaveLength(1),
    );
    const now = w.t.heart.borosHeadId("app");
    expect(now).toBeDefined();
    expect(now).not.toBe(w.head.id);
    await w.t.heart.watches.tick();
    expect(w.heard.filter((text) => text.includes('Watch "one" fired'))).toHaveLength(1);
  });

  it("writes an expired watch's line from the heart's timer, with no turn", async () => {
    let now = new Date("2026-12-20T10:00:00Z");
    const heard: string[] = [];
    const t = setup(
      {
        respond: (_opts, text) => {
          heard.push(text);
          return "ok";
        },
      },
      undefined,
      { now: () => now },
    );
    const head = t.heart.head("app");
    const made = t.heart.watches.create({
      project: "app",
      session: head.id,
      title: "soon",
      condition: { type: "quota_reset", runtime: "fake" },
      minutes: 5,
    });
    expect(made.ok).toBe(true);
    await t.heart.eventConsumers.idle();
    now = new Date("2026-12-20T10:06:00Z");
    await t.heart.watches.tick();
    const lines = t.heart.d.db
      .all<{ text: string }>("SELECT text FROM messages WHERE session_id = ?", head.id)
      .map((m) => m.text);
    expect(lines).toContain('Watch "soon" expired before its condition held.');
    expect(heard.some((text) => text.includes("soon"))).toBe(false);
  });

  it("gives the chat exactly one turn when the heart stops after the turn and before marking it delivered", async () => {
    const w = await watching([["APP-1", { status: "review" }]]);
    await w
      .tool("boros_watch")
      .handler({ title: "one", condition: { type: "cards_done", cards: ["APP-1"] } });
    const fired = () => w.heard.filter((text) => text.includes('Watch "one" fired'));
    await w.merge("APP-1");
    await w.settle();
    await vi.waitFor(() => expect(fired()).toHaveLength(1));
    await w.settle();
    // What a heart that died right after the turn leaves: the chat holds the message, the mark is not written.
    w.t.heart.d.db.run("UPDATE watches SET delivered_at = NULL");
    const h = await w.restart();
    await w.settle(h);
    await h.watches.tick();
    await h.watches.tick();
    expect(fired()).toHaveLength(1);
    expect(w.lines(w.head.id).filter((l) => l.includes('Watch "one" fired'))).toHaveLength(1);
    expect(h.d.db.all("SELECT id FROM watches WHERE delivered_at IS NULL")).toEqual([]);
  });

  it("joins the message a quota-paused chat waits to send again, which reaches the head in one turn", async () => {
    let now = Date.parse("2026-12-20T10:00:00Z");
    let refuse = 0;
    const w = await watching(
      [["APP-1", { status: "review" }]],
      { quota: (opts) => (opts.level === "planner" && refuse-- > 0 ? { resetsAt: null } : undefined) },
      { now: () => new Date(now) },
    );
    await w
      .tool("boros_watch")
      .handler({ title: "one", condition: { type: "cards_done", cards: ["APP-1"] } });
    const fired = () => w.heard.filter((text) => text.includes('Watch "one" fired'));
    // The user's message is refused for quota and waits; the watch's turn is refused behind it.
    refuse = 2;
    await w.t.heart.chat(w.head.id, "please plan");
    expect(w.t.heart.headPause(w.head.id)?.message).toBe("please plan");
    await w.merge("APP-1");
    await w.settle();
    expect(fired()).toEqual([]);
    // The refused turn is the chat's to send again: it waits with the user's message. The watch stays owed until
    // the pause sent it, and the timer sends nothing meanwhile.
    expect(w.t.heart.headPause(w.head.id)?.message).toContain('Watch "one" fired');
    expect(w.t.heart.headPause(w.head.id)?.message).toContain("please plan");
    await w.t.heart.watches.tick();
    await w.t.heart.watches.tick();
    expect(w.t.heart.d.db.all("SELECT id FROM watches WHERE delivered_at IS NULL")).toHaveLength(1);
    expect(w.lines(w.head.id).filter((l) => l.includes('Watch "one" fired'))).toHaveLength(1);
    now += (w.t.settings.get().feast.quotaRetryMinutes + 1) * 60_000;
    for (let i = 0; i < 2; i++) {
      await w.t.heart.tick();
      await w.t.heart.idle();
    }
    await w.t.heart.watches.tick();
    expect(fired()).toHaveLength(1);
    expect(fired()[0]).toContain("please plan");
    expect(w.t.heart.headPause(w.head.id)).toBeNull();
    // The pause sent it and the head answered: now the watch is delivered, and nothing more is sent.
    expect(w.t.heart.d.db.all("SELECT id FROM watches WHERE delivered_at IS NULL")).toEqual([]);
    await w.t.heart.watches.tick();
    expect(fired()).toHaveLength(1);
  });

  it("is sent again when the runtime refused to resume the chat's session before recording the turn, also across a restart", async () => {
    const w = await watching([
      ["APP-1", { status: "review" }],
      ["APP-2", { status: "review" }],
    ]);
    for (const card of ["APP-1", "APP-2"])
      await w.tool("boros_watch").handler({ title: card, condition: { type: "cards_done", cards: [card] } });
    const fired = (title: string) => w.heard.filter((text) => text.includes(`Watch "${title}" fired`));
    const said = (title: string) => w.lines(w.head.id).filter((l) => l.includes(`Watch "${title}" fired`));
    const owed = (heart: Heart) =>
      heart.d.db.all("SELECT id FROM watches WHERE state = 'fired' AND delivered_at IS NULL");
    /** The runtime could not resume the chat's session: its next send is refused before anything is recorded. */
    const refuseNext = (heart: Heart) =>
      (heart.sessions as unknown as { refused: Set<string> }).refused.add(w.head.id);
    await vi.waitFor(() => expect(w.t.heart.sessions.get(w.head.id)?.state).not.toBe("running"));
    refuseNext(w.t.heart);
    await w.merge("APP-1");
    await w.settle();
    // The turn came back refused: the chat holds nothing of it, so the watch is not delivered.
    expect(fired("APP-1")).toEqual([]);
    expect(said("APP-1")).toEqual([]);
    expect(owed(w.t.heart)).toHaveLength(1);
    await w.t.heart.watches.tick();
    expect(fired("APP-1")).toHaveLength(1);
    expect(said("APP-1")).toHaveLength(1);
    expect(owed(w.t.heart)).toEqual([]);
    // The same refusal, and the heart restarts before the next try: the new heart still owes the turn.
    refuseNext(w.t.heart);
    await w.merge("APP-2");
    await w.settle();
    expect(said("APP-2")).toEqual([]);
    expect(owed(w.t.heart)).toHaveLength(1);
    const h = await w.restart();
    await w.settle(h);
    await h.watches.tick();
    await h.watches.tick();
    expect(fired("APP-2")).toHaveLength(1);
    expect(said("APP-2")).toHaveLength(1);
    expect(owed(h)).toEqual([]);
  });

  it("wakes the project's Boros Head when the chat was archived while its quota pause held the watch's turn", async () => {
    let now = Date.parse("2026-12-20T10:00:00Z");
    let refuse = 0;
    const w = await watching(
      [["APP-1", { status: "review" }]],
      { quota: (opts) => (opts.level === "planner" && refuse-- > 0 ? { resetsAt: null } : undefined) },
      { now: () => new Date(now) },
    );
    await w
      .tool("boros_watch")
      .handler({ title: "one", condition: { type: "cards_done", cards: ["APP-1"] } });
    const fired = () => w.heard.filter((text) => text.includes('Watch "one" fired'));
    const owed = () => w.t.heart.d.db.all("SELECT id FROM watches WHERE delivered_at IS NULL");
    refuse = 1;
    await w.merge("APP-1");
    await w.settle();
    expect(w.t.heart.headPause(w.head.id)?.message).toContain('Watch "one" fired');
    expect(owed()).toHaveLength(1);
    // The chat is archived before its pause tries again: the pause drops what it held, unsent.
    w.t.heart.archiveChat(w.head.id);
    await w.t.heart.watches.tick();
    expect(fired()).toEqual([]);
    expect(owed()).toHaveLength(1);
    now += (w.t.settings.get().feast.quotaRetryMinutes + 1) * 60_000;
    w.t.heart.continuePausedHeads();
    expect(w.t.heart.headPause(w.head.id)).toBeNull();
    await w.t.heart.watches.tick();
    await vi.waitFor(() => expect(fired()).toHaveLength(1));
    await w.settle();
    const boros = w.t.heart.borosHeadId("app");
    expect(boros).toBeDefined();
    expect(boros).not.toBe(w.head.id);
    expect(w.lines(boros ?? "").filter((l) => l.includes('Watch "one" fired'))).toHaveLength(1);
    expect(owed()).toEqual([]);
    await w.t.heart.watches.tick();
    expect(fired()).toHaveLength(1);
  });

  it("finds the turn the chat took when the secret masking setting changed before the heart marked it", async () => {
    const w = await watching([
      ["APP-1", { status: "review" }],
      ["APP-2", { status: "review" }],
    ]);
    const steps: Array<[string, boolean]> = [
      ["APP-1", true],
      ["APP-2", false],
    ];
    for (const [card, masked] of steps) {
      // A title that reads like a secret: the chat stores it masked or as written, by the setting at that time.
      const title = `${card} password=hunter2hunter2`;
      w.t.settings.update({ transcripts: { maskSecrets: masked } });
      await w.tool("boros_watch").handler({ title, condition: { type: "cards_done", cards: [card] } });
      const fired = () => w.heard.filter((text) => text.includes(`Watch "${card} password=`));
      await w.merge(card);
      await w.settle();
      await vi.waitFor(() => expect(fired()).toHaveLength(1));
      await w.settle();
      expect(w.lines(w.head.id).some((l) => l.includes(`${card} password=[REDACTED]`))).toBe(masked);
      // The heart died before the mark, and the setting is the other way when it looks for the turn.
      w.t.heart.d.db.run("UPDATE watches SET delivered_at = NULL WHERE title = ?", title);
      w.t.settings.update({ transcripts: { maskSecrets: !masked } });
      await w.t.heart.watches.tick();
      await w.t.heart.watches.tick();
      expect(fired()).toHaveLength(1);
      expect(w.t.heart.d.db.all("SELECT id FROM watches WHERE delivered_at IS NULL")).toEqual([]);
    }
  });

  it("is its chat's first refused message when the quota refuses the watch's turn, and is sent again once", async () => {
    let now = Date.parse("2026-12-20T10:00:00Z");
    let refuse = 0;
    const w = await watching(
      [["APP-1", { status: "review" }]],
      { quota: (opts) => (opts.level === "planner" && refuse-- > 0 ? { resetsAt: null } : undefined) },
      { now: () => new Date(now) },
    );
    await w
      .tool("boros_watch")
      .handler({ title: "one", condition: { type: "cards_done", cards: ["APP-1"] } });
    const fired = () => w.heard.filter((text) => text.includes('Watch "one" fired'));
    refuse = 1;
    await w.merge("APP-1");
    await w.settle();
    expect(fired()).toEqual([]);
    expect(w.t.heart.headPause(w.head.id)?.message).toContain('Watch "one" fired');
    await w.t.heart.watches.tick();
    now += (w.t.settings.get().feast.quotaRetryMinutes + 1) * 60_000;
    for (let i = 0; i < 2; i++) {
      await w.t.heart.tick();
      await w.t.heart.idle();
    }
    await w.t.heart.watches.tick();
    expect(fired()).toHaveLength(1);
  });

  it("wakes no chat after a restart before the heart has its sessions back", async () => {
    const w = await watching([["APP-1", { status: "review" }]]);
    await w
      .tool("boros_watch")
      .handler({ title: "one", condition: { type: "cards_done", cards: ["APP-1"] } });
    w.t.heart.eventConsumers.stop();
    w.merged("APP-1");
    const sessions = w.t.fake.sessions.length;
    stopHeart();
    const h = new Heart({ ...w.t.heart.d });
    replaceHeart(h);
    // The boot recovery (Heart.recover) is still attaching to the sessions the supervisor kept.
    let back: () => void = () => {};
    h.recovering = new Promise<void>((r) => {
      back = r;
    });
    await h.eventConsumers.idle();
    await new Promise((r) => setTimeout(r, 50));
    expect(h.d.db.get<{ state: string }>("SELECT state FROM watches")?.state).toBe("fired");
    expect(w.t.fake.sessions.length).toBe(sessions);
    expect(w.heard.filter((text) => text.includes('Watch "one" fired'))).toEqual([]);
    back();
    await w.settle(h);
    await vi.waitFor(() =>
      expect(w.heard.filter((text) => text.includes('Watch "one" fired'))).toHaveLength(1),
    );
  });

  it("shows a card a bite deferred behind its dependency after that card, with the card it waits for", async () => {
    const w = await watching([
      ["APP-1", { status: "ready", dependsOn: ["APP-2"] }],
      ["APP-2", { status: "ready" }],
    ]);
    // The eat is paused, so nothing starts; the bite of APP-1 is deferred into the start queue, ahead of APP-2.
    await w.t.heart.command("app", "bask");
    await w.t.heart.command("app", "bite", "APP-1");
    const board = w.t.heart.boardViewOf(w.project, w.t.heart.cachedCards("app"));
    expect(board.find((c) => c.id === "APP-1")?.startQueue?.position).toBe(1);
    await w.tool("boros_goal").handler({ title: "ship", cards: ["APP-1", "APP-2"] });
    const shown = w.checklist();
    expect(shown.map((i) => i[0])).toEqual(["APP-2", "APP-1"]);
    expect(shown[1]?.[2]).toBe("waits for APP-2 (ready)");
  });

  it("shows a card a bite deferred first with its place, not the bask hold, once its dependency is done while the eat is paused", async () => {
    const w = await watching([
      ["APP-1", { status: "ready", dependsOn: ["APP-2"] }],
      ["APP-2", { status: "review" }],
      ["APP-3", { status: "ready", priority: "high" }],
    ]);
    await w.t.heart.command("app", "bask");
    await w.t.heart.command("app", "bite", "APP-1");
    expect(w.t.heart.biteQueue.has("app", "APP-1")).toBe(true);
    await w.tool("boros_goal").handler({ title: "ship", cards: ["APP-3", "APP-1", "APP-2", "APP-3"] });
    const bask = "the eat is paused (bask): bite a card or eat again to start them";
    expect(w.checklist()).toEqual([
      ["APP-2", "review", null],
      ["APP-3", "ready", bask],
      ["APP-1", "ready", "waits for APP-2 (review)"],
    ]);
    // The dependency ends during the bask: the scheduler starts the deferred bite whether or not the project eats.
    await w.merge("APP-2");
    await w.settle();
    expect(w.t.heart.biteQueue.has("app", "APP-1")).toBe(true);
    const shown = w.checklist();
    expect(shown.map((i) => i[0])).toEqual(["APP-2", "APP-1", "APP-3"]);
    expect(shown[1]?.[2]).toMatch(/^place 1 in the start queue \(/);
    expect(shown[2]).toEqual(["APP-3", "ready", bask]);
    // The board's own hold for the column is that first card's too: nothing holds it.
    const board = w.t.heart.boardViewOf(w.project, w.t.heart.cachedCards("app"));
    expect(board.find((c) => c.id === "APP-1")?.startHold).toBeUndefined();
    // A hold of its own still shows: the pause was the only one that does not apply to it.
    w.t.heart.editing.add("app/APP-1");
    expect(w.checklist()[1]).toEqual(["APP-1", "ready", "it is being edited"]);
    w.t.heart.editing.delete("app/APP-1");
  });

  it("ends the watches' timer when the heart stops", () => {
    const t = setup({ respond: () => "ok" });
    const stop = vi.spyOn(t.heart.watches, "stop");
    t.heart.eventConsumers.stop();
    expect(stop).toHaveBeenCalled();
  });
});

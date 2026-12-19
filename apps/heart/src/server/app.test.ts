import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AttemptState,
  Card,
  CardAttempts,
  type CardStatus,
  CommandReply,
  ModelCatalogueResponse,
  type SessionInfo,
  withCardPriority,
} from "@boros/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setup as heartSetup, newCard, report, stopHeart } from "../../test/heart-setup";
import type { Heart } from "../heart";
import { createApp } from "./app";

/** The app over a fake heart whose runner waits for no approval; the card has the given status. */
function setup(status: CardStatus | null) {
  const heart = {
    runner: { approve: () => false },
    cardDetails: async (_project: string, id: string) => (status ? { card: { id, status } } : null),
  };
  const { app } = createApp({
    heart: heart as unknown as Heart,
    settings: {} as never,
    passkeys: {} as never,
    uiDist: join(tmpdir(), "no-ui"),
    settingsRepo: tmpdir(),
    authDisabled: true,
  });
  return async () => {
    const r = await app.request("/api/cards/app/APP-1/approve", { method: "POST" });
    return { status: r.status, body: await r.json() };
  };
}

describe("approving a merge", () => {
  it.each(["merging", "done"] as const)("answers ok to a second approve of a %s card", async (status) => {
    expect(await setup(status)()).toEqual({ status: 200, body: { ok: true } });
  });

  it.each(["awaiting_approval", "blocked", "review"] as const)(
    "refuses an approve of a %s card the heart is not waiting on",
    async (status) => {
      expect((await setup(status)()).body).toEqual({ ok: false });
    },
  );

  it("refuses an approve of an unknown card", async () => {
    expect((await setup(null)()).body).toEqual({ ok: false });
  });
});

/** The app over a real heart whose sweep ledger holds one open item, found by APP-1. */
async function sweepSetup() {
  const env = heartSetup({ respond: () => report("done", { lessons: [] }) });
  const item = env.heart.sweep.add(
    "app",
    "APP-1",
    { title: "Stale flag", path: "docs/ops.md", detail: "names --old" },
    { route: "sweep", decidedBy: "rule", reason: "docs", kind: "docs" },
  );
  const { app } = createApp({
    heart: env.heart,
    settings: env.settings,
    passkeys: { valid: () => true, elevated: () => false } as never,
    uiDist: join(env.root, "no-ui"),
    settingsRepo: env.paths.settingsRepo,
    authDisabled: true,
  });
  const post = async (path: string, body: unknown = {}) => {
    const r = await app.request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: r.status, body: (await r.json()) as { reply?: string; error?: string } };
  };
  return { env, item, post };
}

describe("the sweep ledger in the digest (HEART-126)", () => {
  afterEach(stopHeart);

  it("promotes an open item to a card and records it in the undo log", async () => {
    const t = await sweepSetup();
    const r = await t.post(`/api/projects/app/sweep/${t.item.id}/promote`);
    expect(r.status).toBe(200);
    const item = t.env.heart.sweep.get("app", t.item.id);
    expect(item?.status).toBe("promoted");
    const card = /\((FIX-\d+)\)$/.exec(item?.outcomeReason ?? "")?.[1] ?? "";
    expect(t.env.backend.cards.get(`app/${card}`)?.title).toBe("Stale flag");
    expect(t.env.heart.undoLog.list("app", true)).toEqual([
      expect.objectContaining({ action: "promote_sweep_item", card, undoable: true }),
    ]);
    expect(r.body.reply).toContain(card);
  });

  it("drops an open item as obsolete with the user's reason and records it in the undo log", async () => {
    const t = await sweepSetup();
    const r = await t.post(`/api/projects/app/sweep/${t.item.id}/drop`, { reason: "the flag is gone" });
    expect(r.status).toBe(200);
    expect(t.env.heart.sweep.get("app", t.item.id)).toMatchObject({
      status: "obsolete",
      outcomeReason: "dropped by the user: the flag is gone",
    });
    expect(t.env.heart.undoLog.list("app", true)).toEqual([
      expect.objectContaining({ action: "drop_sweep_item", card: "APP-1", undoable: true }),
    ]);
  });

  it("lists the promote and the drop as actions to undo in the digest, and drops the item from its sweep section", async () => {
    const t = await sweepSetup();
    const other = t.env.heart.sweep.add(
      "app",
      "APP-1",
      { title: "Dead helper", path: "src/old.ts", detail: "unused" },
      { route: "sweep", decidedBy: "rule", reason: "cleanup", kind: "cleanup" },
    );
    expect((await t.env.heart.digestOf("app")).sweep?.open.map((i) => i.id)).toEqual([t.item.id, other.id]);
    await t.post(`/api/projects/app/sweep/${t.item.id}/promote`);
    await t.post(`/api/projects/app/sweep/${other.id}/drop`, { reason: "not worth it" });
    const digest = await t.env.heart.digestOf("app");
    expect(digest.sweep?.open).toEqual([]);
    expect(digest.sweep?.metrics).toMatchObject({ ended: 2, obsolete: 1, obsoleteShare: 0.5 });
    const actions = digest.items.filter((i) => i.kind === "action");
    expect(actions.map((i) => [i.title.replace(/^U-\d+ · \S+: /, ""), i.verbs])).toEqual([
      ["promote_sweep_item", ["undo"]],
      ["drop_sweep_item", ["undo"]],
    ]);
  });

  it("undoing a drop or a promote sends the item back to the ledger, cancelling the promoted card", async () => {
    const t = await sweepSetup();
    await t.post(`/api/projects/app/sweep/${t.item.id}/drop`, { reason: "not worth it" });
    const [drop] = t.env.heart.undoLog.list("app", true);
    await t.env.heart.undo(drop?.id ?? "");
    expect(t.env.heart.sweep.get("app", t.item.id)?.status).toBe("open");

    await t.post(`/api/projects/app/sweep/${t.item.id}/promote`);
    const [promote] = t.env.heart.undoLog.list("app", true);
    const entry = await t.env.heart.undo(promote?.id ?? "");
    expect(t.env.heart.sweep.get("app", t.item.id)?.status).toBe("open");
    expect(t.env.backend.cards.get(`app/${promote?.card}`)?.status).toBe("cancelled");
    expect(entry.undoNote).toContain(`sweep #${t.item.id} is back in the sweep ledger.`);
  });

  it("refuses to act on an item that is not open", async () => {
    const t = await sweepSetup();
    await t.post(`/api/projects/app/sweep/${t.item.id}/drop`, { reason: "gone" });
    const r = await t.post(`/api/projects/app/sweep/${t.item.id}/promote`);
    expect(r.status).toBe(400);
    expect(r.body.error).toContain("is obsolete");
    expect(t.env.heart.undoLog.list("app", true)).toHaveLength(1);
  });

  it("refuses a drop without a reason", async () => {
    const t = await sweepSetup();
    const r = await t.post(`/api/projects/app/sweep/${t.item.id}/drop`, { reason: "  " });
    expect(r.status).toBe(400);
    expect(t.env.heart.sweep.get("app", t.item.id)?.status).toBe("open");
  });
});

/** The app over a fake heart whose sessions are the given ones, with the supervision's state of each. */
function attemptsSetup(sessions: Array<Partial<SessionInfo>>, states: Record<string, AttemptState>) {
  const listed: string[] = [];
  const heart = {
    sessions: {
      list: (project: string | null) => {
        listed.push(String(project));
        return sessions;
      },
      attemptState: (id: string) => states[id] ?? null,
    },
  };
  const { app } = createApp({
    heart: heart as unknown as Heart,
    settings: {} as never,
    passkeys: {} as never,
    uiDist: join(tmpdir(), "no-ui"),
    settingsRepo: tmpdir(),
    authDisabled: true,
  });
  return { app, listed };
}

describe("card attempt states (HEART-124)", () => {
  it("answers each card's attempt state from the project's live supervised sessions", async () => {
    const t = attemptsSetup(
      [
        { id: "f1", cardId: "APP-1", kind: "fang", state: "running" },
        { id: "c2", cardId: "APP-2", kind: "chew", state: "running" },
        { id: "h1", cardId: null, kind: "head", state: "running" },
      ],
      { f1: "stalled", c2: "waiting-quota", h1: "working" },
    );
    const r = await t.app.request("/api/projects/app/attempts");
    expect(r.status).toBe(200);
    expect(CardAttempts.parse(await r.json())).toEqual([
      { cardId: "APP-1", state: "stalled", sessionId: "f1", kind: "fang" },
      { cardId: "APP-2", state: "waiting-quota", sessionId: "c2", kind: "chew" },
    ]);
    expect(t.listed).toEqual(["app"]);
  });

  it("leaves out a card whose session ended or is not supervised", async () => {
    const t = attemptsSetup(
      [
        { id: "f1", cardId: "APP-1", kind: "fang", state: "ended" },
        { id: "f2", cardId: "APP-2", kind: "fang", state: "running" },
      ],
      { f1: "working" },
    );
    const r = await t.app.request("/api/projects/app/attempts");
    expect(await r.json()).toEqual([]);
  });
});

/** A real heart whose project `app` holds these Ready cards (or any other status given), its head and the app. */
async function seeded(cards: Array<Partial<Card> & { id: string }>) {
  // The head answers each message with the reply set by `say`.
  let next = "ok";
  const t = heartSetup({
    respond: (opts) => {
      if (opts.level !== "planner") return "ok";
      const answer = next;
      next = "ok";
      return answer;
    },
  });
  const project = t.heart.projects.get("app");
  for (const [i, c] of cards.entries())
    await t.backend.createCard(
      project,
      withCardPriority(
        Card.parse({
          ...newCard(c.id),
          writeScope: [`src/${c.id}/**`],
          project: "app",
          status: "ready",
          createdAt: `2026-12-0${i + 1}T00:00:00Z`,
          ...c,
        }),
        c.priority ?? "normal",
      ),
    );
  const head = t.heart.head("app");
  /** The head sends this action block; card actions run at once (ADR 0026). */
  const say = async (action: unknown) => {
    next = `\`\`\`boros-action\n${JSON.stringify(action)}\n\`\`\``;
    await t.heart.chat(head.id, "do it");
  };
  const card = (id: string) => t.backend.cards.get(`app/${id}`);
  const priorityOf = (id: string) => {
    const c = card(id);
    return c && { priority: c.priority, rank: c.rank, priorityCritical: c.priorityCritical };
  };
  const { app } = createApp({
    heart: t.heart,
    settings: t.settings,
    passkeys: {} as never,
    uiDist: join(t.root, "no-ui"),
    settingsRepo: t.paths.settingsRepo,
    authDisabled: true,
  });
  const edit = (id: string, body: unknown) =>
    app.request(`/api/cards/app/${id}/edit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  return { ...t, say, card, priorityOf, edit };
}

describe("priority and rank in card actions and the card edit (HEART-121)", () => {
  afterEach(stopHeart);
  const ready = (id: string, extra: Record<string, unknown> = {}) => ({ ...newCard(id), ...extra });

  it("create_cards takes priority and rank for Ready and backlog cards", async () => {
    const t = await seeded([]);
    await t.say({
      action: "create_cards",
      cards: [
        ready("APP-?1", { priority: "high", rank: 3 }),
        {
          id: "APP-?2",
          title: "Idea",
          repo: "web",
          type: "fix",
          description: "x",
          backlog: "near-term",
          priority: "critical",
        },
        ready("APP-?3"),
      ],
    });
    expect(t.priorityOf("APP-1")).toEqual({ priority: "high", rank: 3, priorityCritical: false });
    expect(t.priorityOf("APP-2")).toEqual({ priority: "critical", rank: null, priorityCritical: true });
    expect(t.priorityOf("APP-3")).toEqual({ priority: "normal", rank: null, priorityCritical: false });
  });

  it("promote_card takes priority and rank", async () => {
    const t = await seeded([{ id: "APP-1", status: "backlog", backlog: "near-term" }]);
    await t.say({
      action: "promote_card",
      card: "APP-1",
      fields: {
        writeScope: ["src/APP-1/**"],
        acceptance: ["it works"],
        tokenBudget: 300000,
        risk: "low",
        priority: "critical",
        rank: 1,
      },
    });
    expect(t.card("APP-1")?.status).toBe("ready");
    expect(t.priorityOf("APP-1")).toEqual({ priority: "critical", rank: 1, priorityCritical: true });
  });

  it("update_card sets priority and rank, and clears the rank with null", async () => {
    const t = await seeded([{ id: "APP-1", priority: "critical", rank: 2 }]);
    await t.say({ action: "update_card", card: "APP-1", reason: "x", changes: { priority: "low" } });
    expect(t.priorityOf("APP-1")).toEqual({ priority: "low", rank: 2, priorityCritical: false });
    await t.say({ action: "update_card", card: "APP-1", reason: "x", changes: { rank: null } });
    expect(t.priorityOf("APP-1")).toEqual({ priority: "low", rank: null, priorityCritical: false });
  });

  it("update_card sets the priority and rank of a backlog card", async () => {
    const t = await seeded([{ id: "APP-1", status: "backlog", backlog: "near-term" }]);
    await t.say({
      action: "update_card",
      card: "APP-1",
      reason: "x",
      changes: { priority: "high", rank: 1 },
    });
    expect(t.priorityOf("APP-1")).toEqual({ priority: "high", rank: 1, priorityCritical: false });
    expect(t.card("APP-1")?.status).toBe("backlog");
  });

  it.each([
    ["ready", {}],
    ["backlog", { status: "backlog" as const, backlog: "near-term" as const }],
  ])("the user's edit sets priority and rank of a %s card", async (_status, extra) => {
    const t = await seeded([{ id: "APP-1", priority: "critical", ...extra }]);
    expect((await t.edit("APP-1", { priority: "high", rank: 4 })).status).toBe(200);
    expect(t.priorityOf("APP-1")).toEqual({ priority: "high", rank: 4, priorityCritical: false });
  });

  it("the user's edit refuses a rank below 1", async () => {
    const t = await seeded([{ id: "APP-1" }]);
    expect((await t.edit("APP-1", { rank: 0 })).status).toBe(400);
    expect(t.priorityOf("APP-1")?.rank).toBeNull();
  });

  it("the user's edit still accepts the deprecated priorityCritical", async () => {
    const t = await seeded([{ id: "APP-1" }]);
    expect((await t.edit("APP-1", { priorityCritical: true })).status).toBe(200);
    expect(t.priorityOf("APP-1")).toEqual({ priority: "critical", rank: null, priorityCritical: true });
    expect((await t.edit("APP-1", { priorityCritical: false })).status).toBe(200);
    expect(t.priorityOf("APP-1")).toEqual({ priority: "normal", rank: null, priorityCritical: false });
  });
});

/** A real heart with Ready cards whose fangs end blocked at once, and the app with a CLI token. */
async function biting(cards: Array<Partial<Card> & { id: string }>) {
  const t = heartSetup({
    respond: (opts) => (opts.level === "executor" ? report("blocked", { summary: "stop here" }) : "ok"),
  });
  const project = t.heart.projects.get("app");
  for (const [i, c] of cards.entries())
    await t.backend.createCard(
      project,
      Card.parse({
        ...newCard(c.id),
        writeScope: [`src/${c.id}/**`],
        project: "app",
        status: "ready",
        createdAt: `2026-12-0${i + 1}T00:00:00Z`,
        ...c,
      }),
    );
  const token = "a".repeat(64);
  const { app } = createApp({
    heart: t.heart,
    settings: t.settings,
    passkeys: {} as never,
    uiDist: join(t.root, "no-ui"),
    settingsRepo: t.paths.settingsRepo,
    authDisabled: true,
    cliToken: token,
  });
  const post = async (path: string, body: unknown) => {
    const r = await app.request(path, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    return CommandReply.parse(await r.json());
  };
  const board = async () => Card.array().parse(await (await app.request("/api/projects/app/cards")).json());
  return { ...t, project, post, board };
}

describe("a bite answers started, refused or deferred (FIX-69)", () => {
  afterEach(stopHeart);

  it("answers each outcome on the app route, and queues the deferred card", async () => {
    const t = await biting([
      { id: "APP-1" },
      { id: "APP-2", dependsOn: ["APP-1"] },
      { id: "APP-3", status: "blocked" },
    ]);
    const bite = (card: string) => t.post("/api/command", { project: "app", command: "bite", arg: card });

    const deferred = await bite("APP-2");
    expect(deferred.bite).toMatchObject({
      outcome: "deferred",
      card: "APP-2",
      startsWhen: "once APP-1 is done",
    });
    expect(deferred.reply).toBe(deferred.bite?.text);
    expect(t.heart.biteQueue.list().map((e) => e.card)).toEqual(["APP-2"]);

    const refused = await bite("APP-3");
    expect(refused.bite).toMatchObject({
      outcome: "refused",
      card: "APP-3",
      startsWhen: null,
      startsAt: null,
    });
    expect(refused.reply).toContain("APP-3 is blocked, not ready");

    const started = await bite("APP-1");
    expect(started.bite).toMatchObject({ outcome: "started", card: "APP-1" });
    expect(started.reply).toMatch(/^Next: APP-1 /);
    await t.heart.idle();
  });

  it("answers deferred 'after the update restart' to `boros bite` during an update drain", async () => {
    const t = await biting([{ id: "APP-1" }]);
    t.heart.updater.holding = () => true;
    const answer = await t.post("/api/cli/command", { project: "app", command: "bite", arg: "APP-1" });
    expect(answer.bite).toMatchObject({
      outcome: "deferred",
      card: "APP-1",
      startsWhen: "after the update restart",
    });
    expect(answer.reply).toContain("after the update restart");
    expect(t.heart.runningCards()).toEqual([]);
    expect(t.heart.biteQueue.list().map((e) => e.card)).toEqual(["APP-1"]);
  });

  it("sends queued Ready cards with their place and wait reason, and finished cards with their done time", async () => {
    const t = await biting([{ id: "APP-1" }, { id: "APP-2", dependsOn: ["APP-1"] }, { id: "APP-3" }]);
    await t.post("/api/command", { project: "app", command: "bite", arg: "APP-2" });
    const three = t.backend.cards.get("app/APP-3");
    if (!three) throw new Error("APP-3 is missing");
    await t.heart.setCardStatus(t.project, three, "done", { merged: false });
    const board = await t.board();
    const of = (id: string) => board.find((c) => c.id === id);
    expect(of("APP-2")?.startQueue).toEqual({
      position: 1,
      reason: expect.stringContaining("it waits for APP-1"),
    });
    expect(of("APP-1")?.startQueue).toMatchObject({ position: 2 });
    expect(of("APP-3")?.startQueue).toBeUndefined();
    expect(of("APP-3")?.doneAt).toEqual(expect.any(String));
    expect(of("APP-1")?.doneAt).toBeUndefined();
  });
});

describe("model catalogue and card model override routes (UI-51)", () => {
  afterEach(stopHeart);

  async function modelSetup() {
    const t = heartSetup({ respond: () => report("done", { lessons: [] }) });
    await t.backend.createCard(
      t.heart.projects.get("app"),
      Card.parse({
        ...newCard("APP-1"),
        writeScope: ["src/**"],
        project: "app",
        status: "ready",
        createdAt: "2026-12-01T00:00:00Z",
      }),
    );
    const { app } = createApp({
      heart: t.heart,
      settings: t.settings,
      passkeys: {} as never,
      uiDist: join(t.root, "no-ui"),
      settingsRepo: t.paths.settingsRepo,
      authDisabled: true,
    });
    const send = (method: string, body?: unknown) =>
      app.request("/api/cards/app/APP-1/model", {
        method,
        headers: { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    return { t, app, send };
  }

  it("serves every enabled AI with its models grouped by AI", async () => {
    const { app } = await modelSetup();
    const body = ModelCatalogueResponse.parse(await (await app.request("/api/models")).json());
    expect(body.ais.map((a) => a.runtime)).toContain("fake");
    expect(body.ais.find((a) => a.runtime === "fake")?.models).toEqual([{ id: "fake", label: "Fake model" }]);
  });

  it("answers default for a card without an override", async () => {
    const { send } = await modelSetup();
    expect(await (await send("GET")).json()).toEqual({ inUse: "default" });
  });

  it("sets an override that persists with the card, then removes it", async () => {
    const { t, send } = await modelSetup();
    const pin = { runtime: "fake", model: "fake", effort: "high" };
    expect((await send("PUT", pin)).status).toBe(200);
    expect(t.backend.cards.get("app/APP-1")?.modelOverride).toEqual(pin);
    expect(await (await send("GET")).json()).toEqual({ inUse: pin });
    expect((await send("DELETE")).status).toBe(200);
    expect(t.backend.cards.get("app/APP-1")?.modelOverride).toBeUndefined();
    expect(await (await send("GET")).json()).toEqual({ inUse: "default" });
  });

  it("pins and unpins a model for the CLI's token-authenticated route", async () => {
    const t = heartSetup({ respond: () => report("done", { lessons: [] }) });
    await t.backend.createCard(
      t.heart.projects.get("app"),
      Card.parse({
        ...newCard("APP-1"),
        writeScope: ["src/**"],
        project: "app",
        status: "ready",
        createdAt: "2026-12-01T00:00:00Z",
      }),
    );
    const token = "a".repeat(64);
    const { app } = createApp({
      heart: t.heart,
      settings: t.settings,
      passkeys: {} as never,
      uiDist: join(t.root, "no-ui"),
      settingsRepo: t.paths.settingsRepo,
      cliToken: token,
    });
    const post = (model: unknown) =>
      app.request("/api/cli/model", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ project: "app", card: "APP-1", model }),
      });
    const pin = { runtime: "fake", model: "fake" };
    expect((await post(pin)).status).toBe(200);
    expect(t.backend.cards.get("app/APP-1")?.modelOverride).toEqual(pin);
    expect((await post(null)).status).toBe(200);
    expect(t.backend.cards.get("app/APP-1")?.modelOverride).toBeUndefined();
    expect((await post({ runtime: "fake", model: "nope" })).status).toBe(400);
  });

  it("refuses a model the runtime does not offer", async () => {
    const { send } = await modelSetup();
    expect((await send("PUT", { runtime: "fake", model: "nope" })).status).toBe(400);
  });
});

describe("the model performance route (boros#1282)", () => {
  afterEach(stopHeart);

  async function get(path: string) {
    const env = heartSetup({ respond: () => report("done", { lessons: [] }) });
    const at = new Date(Date.now() - 3_600_000).toISOString();
    env.db.run(
      "INSERT INTO cards (project, id, status, risk, json, updated_at) VALUES ('app', 'APP-1', 'done', 'medium', '{}', ?)",
      at,
    );
    env.db.run(
      `INSERT INTO llm_calls (semconv_version, at, provider, runtime, request_model, response_model, input_tokens,
         output_tokens, cache_read_input_tokens, cache_creation_input_tokens, cache_creation_1h_input_tokens,
         web_search_requests, project, card_id, session_id, phase, attempt, source, price_table_version, role)
       VALUES ('v', ?, 'p', 'claude', 'opus', 'sonnet', 1, 1, 0, 0, 0, 0, 'app', 'APP-1', 's1', 'review', 1, 'call', 'v', 'chew')`,
      at,
    );
    const { app } = createApp({
      heart: env.heart,
      settings: env.settings,
      passkeys: { valid: () => true, elevated: () => false } as never,
      uiDist: join(env.root, "no-ui"),
      settingsRepo: env.paths.settingsRepo,
      authDisabled: true,
    });
    const r = await app.request(path);
    return { status: r.status, body: (await r.json()) as Record<string, unknown> };
  }

  it("answers the cells of a role and risk, with null fields marked unknown", async () => {
    const r = await get("/api/projects/app/model-performance?role=review&risk=medium");
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      project: "app",
      cells: [
        {
          requestedModel: "opus",
          observedModel: "sonnet",
          samples: 1,
          outcomes: { merged: 1 },
          tokens: null,
          unknown: ["durationMs", "tokens"],
        },
      ],
    });
  });

  it("answers 400 to an unknown risk and 404 to an unknown project", async () => {
    expect((await get("/api/projects/app/model-performance?risk=huge")).status).toBe(400);
    expect((await get("/api/projects/nope/model-performance")).status).toBe(404);
  });
});

describe("analyses from the API and the CLI (HEART-83)", () => {
  const TOKEN = "a".repeat(64);
  const last = {
    type: "backlog",
    project: "app",
    session: "s1",
    costUsd: 0.5,
    tokens: 1200,
    at: "2026-12-18T00:00:00Z",
  };
  function analysing(measured: typeof last | null = last) {
    const startAnalysis = vi.fn((_p: string, type: string) => ({ id: "c1", title: `Analysis: ${type}` }));
    const heart = { startAnalysis, lastAnalysis: vi.fn(() => measured) };
    const { app } = createApp({
      heart: heart as unknown as Heart,
      settings: {} as never,
      passkeys: {} as never,
      uiDist: join(tmpdir(), "no-ui"),
      settingsRepo: tmpdir(),
      authDisabled: true,
      cliToken: TOKEN,
    });
    const call = (path: string, body?: unknown) =>
      app.request(path, {
        method: body === undefined ? "GET" : "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    return { call, startAnalysis };
  }

  it("starts an analysis from the CLI and returns the measured cost of the last one", async () => {
    const t = analysing();
    const r = await t.call("/api/cli/analyze", { project: "app", type: "backlog" });
    expect(r.status).toBe(200);
    const body = (await r.json()) as { reply: string; last: unknown };
    expect(body.last).toEqual(last);
    expect(body.reply).toContain("$0.50 (1200 tokens)");
    expect(t.startAnalysis).toHaveBeenCalledWith("app", "backlog", undefined);
  });

  it("starts an analysis from the API and returns the measured cost of the last one", async () => {
    const t = analysing();
    const r = await t.call("/api/projects/app/analyses", { type: "throughput" });
    expect(r.status).toBe(200);
    expect(((await r.json()) as { last: unknown }).last).toEqual(last);
    const cost = await t.call("/api/projects/app/analyses/backlog/last");
    expect(((await cost.json()) as { last: unknown }).last).toEqual(last);
  });

  it("answers 400 to a last-cost type that is not a lower-case slug", async () => {
    const t = analysing();
    const r = await t.call("/api/projects/app/analyses/Not%20A%20Type/last");
    expect(r.status).toBe(400);
  });

  it("lists no operator session among the chats of a project", async () => {
    const session = (id: string, role: string) => ({ id, kind: "head", role });
    const heart = {
      sessions: {
        chats: { open: () => [{ sessionId: "chat" }, { sessionId: "op" }] },
        list: () => [session("chat", "head"), session("op", "operator")],
      },
    };
    const { app } = createApp({
      heart: heart as unknown as Heart,
      settings: {} as never,
      passkeys: {} as never,
      uiDist: join(tmpdir(), "no-ui"),
      settingsRepo: tmpdir(),
      authDisabled: true,
      cliToken: TOKEN,
    });
    const r = await app.request("/api/projects/app/chats", { headers: { authorization: `Bearer ${TOKEN}` } });
    expect(((await r.json()) as Array<{ id: string }>).map((x) => x.id)).toEqual(["chat"]);
  });

  it("says no cost was measured when no analysis of the type has finished", async () => {
    const t = analysing(null);
    const r = await t.call("/api/cli/analyze", { project: "app", type: "backlog" });
    expect(((await r.json()) as { reply: string }).reply).toContain("no measured cost");
  });
});

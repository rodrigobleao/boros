import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AttemptState, CardAttempts, type CardStatus, type SessionInfo } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { setup as heartSetup, report, stopHeart } from "../../test/heart-setup";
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

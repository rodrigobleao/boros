import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EventPage, NewEvent, ServerMessage } from "@boros/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setup, stopHeart, until } from "../../test/heart-setup";
import { createApp, liveSocket } from "../server/app";

afterEach(stopHeart);

const created = (card: string, project = "app"): NewEvent => ({
  kind: "card.created",
  project,
  card,
  actor: "user",
  data: { type: "feat" },
});

function boot() {
  const { heart } = setup({});
  const { app } = createApp({
    heart,
    settings: {} as never,
    passkeys: {} as never,
    uiDist: join(tmpdir(), "no-ui"),
    settingsRepo: tmpdir(),
    authDisabled: true,
  });
  /** Only the events of the cards a test names: the heart appends its own. */
  const append = (card: string, project?: string) => heart.events.append(created(card, project)).seq;
  const get = async (path: string) => (await (await app.request(path)).json()) as EventPage;
  return { heart, app, append, get };
}

const cardsOf = (page: Pick<EventPage, "events">) => page.events.map((e) => e.card);

describe("GET /api/projects/:slug/events", () => {
  it("pages a project's events by seq", async () => {
    const t = boot();
    const start = t.append("APP-1") - 1;
    t.append("OTHER-1", "other");
    const second = t.append("APP-2");
    const third = t.append("APP-3");

    const page = await t.get(`/api/projects/app/events?after=${start}&limit=2`);
    expect([cardsOf(page), page.next, page.more]).toEqual([["APP-1", "APP-2"], second, true]);
    const rest = await t.get(`/api/projects/app/events?after=${page.next}&limit=2`);
    expect([cardsOf(rest), rest.next, rest.more]).toEqual([["APP-3"], third, false]);
  });

  it("keeps the asked seq as next when nothing is newer", async () => {
    const t = boot();
    const last = t.append("APP-1");
    expect(await t.get(`/api/projects/app/events?after=${last}`)).toEqual({
      events: [],
      next: last,
      more: false,
    });
  });

  it("rejects a seq or a limit out of range", async () => {
    const t = boot();
    for (const query of ["after=-1", "after=x", "limit=0", "limit=501"])
      expect((await t.app.request(`/api/projects/app/events?${query}`)).status).toBe(400);
  });

  it("answers 404 for a project that is not registered", async () => {
    const t = boot();
    expect((await t.app.request("/api/projects/nope/events")).status).toBe(404);
  });
});

describe("GET /api/cards/:project/:id/events", () => {
  it("pages one card's events by seq", async () => {
    const t = boot();
    const first = t.append("APP-1");
    t.append("APP-2");
    const last = t.append("APP-1");

    const page = await t.get("/api/cards/app/APP-1/events?limit=1");
    expect([page.events.map((e) => e.seq), page.next, page.more]).toEqual([[first], first, true]);
    const rest = await t.get(`/api/cards/app/APP-1/events?after=${page.next}`);
    expect([rest.events.map((e) => e.seq), rest.next, rest.more]).toEqual([[last], last, false]);
  });

  it("rejects a card id that is not one", async () => {
    const t = boot();
    expect((await t.app.request("/api/cards/app/nope/events")).status).toBe(400);
  });
});

describe("the live socket's event stream", () => {
  function connect() {
    const t = boot();
    const received: ServerMessage[] = [];
    const ws = { send: vi.fn((data: string) => void received.push(JSON.parse(data))) };
    const socket = liveSocket(t.heart);
    socket.onOpen(null, ws);
    const send = (message: unknown) => socket.onMessage({ data: JSON.stringify(message) }, ws);
    const streams = () => received.flatMap((m) => (m.type === "events" ? [m] : []));
    const cards = () => streams().flatMap(cardsOf);
    return { ...t, socket, ws, received, send, streams, cards };
  }
  const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

  it("streams a project's events since a seq, then each new one", async () => {
    const t = connect();
    const seen = t.append("APP-1");
    t.append("APP-2");
    await t.send({ type: "events.subscribe", project: "app", after: seen });
    await until(() => t.cards().includes("APP-2"));
    expect(t.cards()).toEqual(["APP-2"]);

    t.append("OTHER-1", "other");
    const last = t.append("APP-3");
    await until(() => t.cards().includes("APP-3"));
    expect(t.cards()).toEqual(["APP-2", "APP-3"]);
    expect(t.streams().at(-1)?.next).toBe(last);
  });

  it("catches up on more events than one message holds, in order", async () => {
    const t = connect();
    const seqs = Array.from({ length: 150 }, (_, i) => t.append(`APP-${i + 1}`));
    await t.send({ type: "events.subscribe", project: "app", after: (seqs[0] ?? 0) - 1 });
    await until(() => t.cards().length === 150);
    expect(t.streams().flatMap((m) => m.events.map((e) => e.seq))).toEqual(seqs);
  });

  it("says where the stream stands when there is nothing to catch up on", async () => {
    const t = connect();
    const last = t.append("APP-1");
    await t.send({ type: "events.subscribe", project: "app", after: last });
    await until(() => t.streams().length > 0);
    expect(t.streams()).toEqual([{ type: "events", project: "app", events: [], next: last }]);
  });

  it("never sends an event of a transaction that rolled back", async () => {
    const t = connect();
    const last = t.append("APP-1");
    await t.send({ type: "events.subscribe", project: "app", after: last });
    expect(() =>
      t.heart.d.db.tx(() => {
        t.append("APP-2");
        throw new Error("rolled back");
      }),
    ).toThrow("rolled back");
    await settled();
    expect(t.cards()).toEqual([]);
  });

  it("replaces a project's stream when asked again", async () => {
    const t = connect();
    const last = t.append("APP-1");
    await t.send({ type: "events.subscribe", project: "app", after: last });
    await t.send({ type: "events.subscribe", project: "app", after: last });
    await settled();
    t.append("APP-2");
    await settled();
    expect(t.cards()).toEqual(["APP-2"]);
  });

  it("sends nothing after the socket closes", async () => {
    const t = connect();
    await t.send({ type: "events.subscribe", project: "app", after: t.append("APP-1") });
    await settled();
    t.socket.onClose();
    const sent = t.ws.send.mock.calls.length;
    t.append("APP-2");
    await settled();
    expect(t.ws.send.mock.calls.length).toBe(sent);
  });

  it("refuses a project that is not registered", async () => {
    const t = connect();
    await t.send({ type: "events.subscribe", project: "nope", after: 0 });
    expect(t.received.at(-1)).toMatchObject({ type: "error" });
  });

  it("answers a message that is not JSON with an error", async () => {
    const t = connect();
    await t.socket.onMessage({ data: "{" }, t.ws);
    expect(t.received.at(-1)).toEqual({ type: "error", message: "invalid message" });
  });
});

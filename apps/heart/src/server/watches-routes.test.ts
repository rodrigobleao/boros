import { join } from "node:path";
import { type Card, Watch } from "@boros/shared";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { Db } from "../db/database";
import { Watches } from "../watches/watches";
import { watchesRoutes } from "./watches-routes";

const opened: Db[] = [];
afterEach(() => {
  for (const db of opened.splice(0)) db.close();
});

/** The route over real watches of project `app`, with no socket: what a chat that just opened can reach. */
function setup() {
  const db = new Db(join(tempDir("watches-routes"), "state.db"));
  opened.push(db);
  const cards = [
    { id: "a#1", title: "One", status: "ready", project: "app", dependsOn: [], consumes: [], produces: [] },
  ] as unknown as Card[];
  const watches = new Watches({
    db,
    now: () => new Date("2026-01-01T00:00:00Z"),
    cards: () => cards,
    cached: () => cards,
    resolve: (_p, ref) => ({ ok: true, id: ref }),
    canonical: (_p, id) => id,
    caughtUp: () => true,
    names: () => [],
    wake: async () => undefined,
    said: () => false,
    paused: () => "waiting",
    chat: (_p, session) => session,
    say: () => () => {},
    publish: () => {},
  });
  const app = new Hono();
  watchesRoutes(app, { hasProject: (slug) => slug === "app", list: (slug) => watches.list(slug) });
  const get = async (path: string) => {
    const r = await app.request(path);
    return { status: r.status, body: (await r.json()) as unknown };
  };
  return { watches, get };
}

describe("GET /api/projects/:slug/watches", () => {
  it("gives a chat that just opened its pinned goal, with no message from the socket", async () => {
    const t = setup();
    const made = t.watches.create({
      project: "app",
      session: "s1",
      title: "ship",
      condition: { type: "cards_done", cards: ["a#1"] },
      goal: true,
    });
    const r = await t.get("/api/projects/app/watches");
    expect(r.status).toBe(200);
    const list = Watch.array().parse(r.body);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: made.ok ? made.id : "", kind: "goal", session: "s1", title: "ship" });
    expect(list[0]?.items).toEqual([{ card: "a#1", title: "One", status: "ready", waiting: null }]);
  });

  it("answers an empty list once the last goal ended or was cancelled, so a reconnect clears a stale pin", async () => {
    const t = setup();
    const made = t.watches.create({
      project: "app",
      session: "s1",
      title: "ship",
      condition: { type: "cards_done", cards: ["a#1"] },
      goal: true,
    });
    if (made.ok) t.watches.cancel("app", made.id);
    expect((await t.get("/api/projects/app/watches")).body).toEqual([]);
  });

  it("refuses a project boros does not know", async () => {
    expect((await setup().get("/api/projects/nope/watches")).status).toBe(404);
  });
});

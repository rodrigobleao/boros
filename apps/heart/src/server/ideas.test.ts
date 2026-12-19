import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { Db } from "../db/database";
import type { Heart } from "../heart";
import { IdeaStore } from "../ideas/store";
import { createApp } from "./app";

function setup() {
  const db = new Db(":memory:");
  let clock = 0;
  const ideas = new IdeaStore(db, () => new Date(Date.UTC(2026, 11, 1, 0, 0, clock++)));
  const recorded: { role: string; text: string }[] = [];
  const heart = {
    ideas,
    projects: { list: () => [{ slug: "app" }, { slug: "web" }] },
    createChat: vi.fn((project: string, title?: string) => ({ id: "chat-1", project, title })),
    chat: vi.fn(async (_id: string, _text: string) => {}),
    headTurn: vi.fn(async (_info: unknown, _text: string, _from: string) => {}),
    archiveChat: vi.fn((_id: string) => undefined),
    sessions: {
      get: (id: string) => ({ id, project: "app", cardId: null }),
      messages: (_id: string) => recorded,
    },
    hub: {},
    systemEvents: {
      userMessage: async (_hub: unknown, _info: unknown, send: () => Promise<void>) => send(),
    },
    problem: vi.fn(),
  };
  const { app } = createApp({
    heart: heart as unknown as Heart,
    settings: {} as never,
    passkeys: {} as never,
    uiDist: join(tmpdir(), "no-ui"),
    settingsRepo: tmpdir(),
    authDisabled: true,
  });
  const post = (path: string, body?: unknown) =>
    app.request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  return { app, heart, post, db, recorded };
}

describe("the ideas API", () => {
  it("stores an open idea once, however often the same client id is posted", async () => {
    const t = setup();
    const first = await t.post("/api/projects/app/ideas", { id: "idea-0001", text: "dark mode" });
    const again = await t.post("/api/projects/app/ideas", { id: "idea-0001", text: "dark mode" });
    expect(first.status).toBe(200);
    expect(await again.json()).toEqual(await first.json());
    const list = (await (await t.app.request("/api/projects/app/ideas")).json()) as { status: string }[];
    expect(list).toHaveLength(1);
    expect(list[0]?.status).toBe("open");
    expect(t.heart.createChat).not.toHaveBeenCalled();
  });

  it("answers 400 and stores nothing for blank text or an invalid id", async () => {
    const t = setup();
    expect((await t.post("/api/projects/app/ideas", { id: "idea-0001", text: "  \n " })).status).toBe(400);
    expect((await t.post("/api/projects/app/ideas", { id: "a/b", text: "x" })).status).toBe(400);
    expect(await (await t.app.request("/api/projects/app/ideas")).json()).toEqual([]);
  });

  it("lists open ideas newest first and deletes one", async () => {
    const t = setup();
    await t.post("/api/projects/app/ideas", { id: "idea-0001", text: "old" });
    await t.post("/api/projects/app/ideas", { id: "idea-0002", text: "new" });
    const list = (await (await t.app.request("/api/projects/app/ideas")).json()) as { id: string }[];
    expect(list.map((i) => i.id)).toEqual(["idea-0002", "idea-0001"]);
    expect((await t.app.request("/api/projects/app/ideas/idea-0002", { method: "DELETE" })).status).toBe(200);
    expect((await t.app.request("/api/projects/app/ideas/idea-0002", { method: "DELETE" })).status).toBe(404);
  });

  it("opens a free chat with the idea's text on interview and takes it off the open list", async () => {
    const t = setup();
    await t.post("/api/projects/app/ideas", { id: "idea-0001", text: "dark mode\nfor the board" });
    const r = await t.post("/api/projects/app/ideas/idea-0001/interview");
    expect(r.status).toBe(200);
    expect(t.heart.createChat).toHaveBeenCalledWith("app", "dark mode");
    expect(t.heart.headTurn).toHaveBeenCalledWith(
      expect.objectContaining({ id: "chat-1" }),
      "dark mode\nfor the board",
      "user",
    );
    expect(await (await t.app.request("/api/projects/app/ideas")).json()).toEqual([]);
    expect(t.heart.ideas.get("idea-0001")?.status).toBe("interviewed");
    expect((await t.post("/api/projects/app/ideas/idea-0001/interview")).status).toBe(404);
  });

  it("gives an idea that reads like a command to the head as a message, never running it", async () => {
    const t = setup();
    await t.post("/api/projects/app/ideas", { id: "idea-0001", text: "lick stop" });
    await t.post("/api/projects/app/ideas/idea-0001/interview");
    expect(t.heart.chat).not.toHaveBeenCalled();
    expect(t.heart.headTurn).toHaveBeenCalledWith(expect.anything(), "lick stop", "user");
  });

  it("creates nothing new when the device sends an idea again after the user deleted it", async () => {
    const t = setup();
    await t.post("/api/projects/app/ideas", { id: "idea-0001", text: "dark mode" });
    await t.app.request("/api/projects/app/ideas/idea-0001", { method: "DELETE" });
    const replay = await t.post("/api/projects/app/ideas", { id: "idea-0001", text: "dark mode" });
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({ id: "idea-0001", status: "deleted", text: "" });
    expect(await (await t.app.request("/api/projects/app/ideas")).json()).toEqual([]);
  });

  it("answers 500, never a refusal, when the idea could not be stored", async () => {
    const t = setup();
    t.db.run("DROP TABLE ideas");
    const r = await t.post("/api/projects/app/ideas", { id: "idea-0001", text: "dark mode" });
    expect(r.status).toBe(500);
    expect(t.heart.problem).toHaveBeenCalledOnce();
  });

  it("answers 404 for a project that does not exist", async () => {
    const t = setup();
    expect((await t.post("/api/projects/gone/ideas", { id: "idea-0001", text: "x" })).status).toBe(404);
    expect((await t.app.request("/api/projects/gone/ideas")).status).toBe(404);
  });

  it("answers 400 to a delete or an interview with an invalid id, before reading the store", async () => {
    const t = setup();
    const get = vi.spyOn(t.heart.ideas, "get");
    const del = vi.spyOn(t.heart.ideas, "delete");
    expect((await t.app.request("/api/projects/app/ideas/a.b", { method: "DELETE" })).status).toBe(400);
    expect((await t.post("/api/projects/app/ideas/a.b/interview")).status).toBe(400);
    expect(get).not.toHaveBeenCalled();
    expect(del).not.toHaveBeenCalled();
  });

  it("puts the idea back on the column when its chat never recorded the opening message", async () => {
    const t = setup();
    await t.post("/api/projects/app/ideas", { id: "idea-0001", text: "dark mode" });
    t.heart.headTurn.mockRejectedValueOnce(new Error("the runtime exited"));
    expect((await t.post("/api/projects/app/ideas/idea-0001/interview")).status).toBe(200);
    await vi.waitFor(() => expect(t.heart.problem).toHaveBeenCalledOnce());
    expect(t.heart.ideas.get("idea-0001")).toMatchObject({ status: "open", sessionId: null });
    expect(t.heart.archiveChat).toHaveBeenCalledWith("chat-1");
  });

  it("keeps the idea interviewed when the head's turn fails after the message was recorded", async () => {
    const t = setup();
    await t.post("/api/projects/app/ideas", { id: "idea-0001", text: "dark mode" });
    t.recorded.push({ role: "user", text: "dark mode" });
    t.heart.headTurn.mockRejectedValueOnce(new Error("the runtime exited"));
    await t.post("/api/projects/app/ideas/idea-0001/interview");
    await vi.waitFor(() => expect(t.heart.problem).toHaveBeenCalledOnce());
    expect(t.heart.ideas.get("idea-0001")?.status).toBe("interviewed");
    expect(t.heart.archiveChat).not.toHaveBeenCalled();
  });
});

describe("interviewing an idea like a typed message", () => {
  function build() {
    const db = new Db(":memory:");
    const ideas = new IdeaStore(db, () => new Date(Date.UTC(2026, 11, 1)));
    const order: string[] = [];
    const heart = {
      ideas,
      projects: { list: () => [{ slug: "app" }] },
      createChat: vi.fn((project: string, title?: string) => ({ id: "chat-1", project, title })),
      headTurn: vi.fn(async () => {
        order.push("headTurn");
      }),
      refreshStatus: vi.fn(async (_project: string) => {
        order.push("refreshStatus");
      }),
      now: () => new Date(Date.UTC(2026, 11, 2, 3, 4, 5)),
      d: { db },
      archiveChat: vi.fn(),
      sessions: {
        get: (id: string) => ({ id, project: "app", cardId: null }),
        messages: () => [],
      },
      hub: {},
      systemEvents: {
        userMessage: async (_hub: unknown, _info: unknown, send: () => Promise<void>) => send(),
      },
      problem: vi.fn(),
    };
    const { app } = createApp({
      heart: heart as unknown as Heart,
      settings: {} as never,
      passkeys: {} as never,
      uiDist: join(tmpdir(), "no-ui"),
      settingsRepo: tmpdir(),
      authDisabled: true,
    });
    const post = (path: string, body?: unknown) =>
      app.request(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    return { heart, db, order, post };
  }

  it("records activity.last when an idea is interviewed", async () => {
    const t = build();
    await t.post("/api/projects/app/ideas", { id: "idea-0001", text: "dark mode" });
    await t.post("/api/projects/app/ideas/idea-0001/interview");
    await vi.waitFor(() => expect(t.heart.headTurn).toHaveBeenCalled());
    expect(t.db.kvGet("activity.last")).toBe("2026-12-02T03:04:05.000Z");
  });

  it("refreshes the project's status before the head's turn", async () => {
    const t = build();
    await t.post("/api/projects/app/ideas", { id: "idea-0001", text: "dark mode" });
    await t.post("/api/projects/app/ideas/idea-0001/interview");
    await vi.waitFor(() => expect(t.heart.headTurn).toHaveBeenCalled());
    expect(t.heart.refreshStatus).toHaveBeenCalledWith("app");
    expect(t.order).toEqual(["refreshStatus", "headTurn"]);
  });
});

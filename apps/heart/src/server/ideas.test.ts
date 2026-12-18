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
  const heart = {
    ideas,
    projects: {
      get: (slug: string) => {
        if (slug !== "app" && slug !== "web") throw new Error(`unknown project ${slug}`);
        return { slug };
      },
    },
    createChat: vi.fn((project: string, title?: string) => ({ id: "chat-1", project, title })),
    chat: vi.fn(async (_id: string, _text: string) => {}),
    headTurn: vi.fn(async (_info: unknown, _text: string, _from: string) => {}),
    sessions: { get: (id: string) => ({ id, project: "app", cardId: null }) },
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
  return { app, heart, post };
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
});

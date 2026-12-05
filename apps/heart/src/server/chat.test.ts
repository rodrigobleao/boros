import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Heart } from "../heart";
import { createApp } from "./app";

function setup(chat: () => Promise<void>) {
  const heart = {
    chat: vi.fn(chat),
    sessions: { get: (id: string) => (id === "head-1" ? { id } : undefined) },
    notifier: { emit: vi.fn(async (_event: string, _title: string, _body: string) => {}) },
  };
  const { app } = createApp({
    heart: heart as unknown as Heart,
    settings: {} as never,
    passkeys: {} as never,
    uiDist: join(tmpdir(), "no-ui"),
    settingsRepo: tmpdir(),
    authDisabled: true,
  });
  const send = (sessionId = "head-1") =>
    app.request("/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId, text: "hello" }),
    });
  return { heart, send };
}

describe("POST /api/chat", () => {
  afterEach(() => vi.restoreAllMocks());

  it("rejects an unknown session without handing it the message", async () => {
    const t = setup(async () => {});
    const r = await t.send("nope");
    expect(r.status).toBe(404);
    expect(await r.json()).toEqual({ error: "unknown session" });
    expect(t.heart.chat).not.toHaveBeenCalled();
  });

  it("answers with the reason when the heart refuses the message at once", async () => {
    const t = setup(async () => {
      throw new Error("this chat has ended; it is in the Trail");
    });
    const r = await t.send();
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({ error: "this chat has ended; it is in the Trail" });
    expect(t.heart.notifier.emit).not.toHaveBeenCalled();
  });

  it("accepts a message without waiting for the agent's turn", async () => {
    const t = setup(() => new Promise<void>(() => {}));
    const r = await t.send();
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true });
  });

  it("logs and notifies a failure that happens after the answer", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    let fail: (e: Error) => void = () => {};
    const t = setup(
      () =>
        new Promise<void>((_resolve, reject) => {
          fail = reject;
        }),
    );
    expect((await t.send()).status).toBe(200);
    fail(new Error("agent crashed"));
    const message = "chat message to session head-1 failed: agent crashed";
    await vi.waitFor(() =>
      expect(t.heart.notifier.emit).toHaveBeenCalledWith("heart.problem", "Problem in chat", message),
    );
    expect(logged).toHaveBeenCalledWith(message);
  });
});

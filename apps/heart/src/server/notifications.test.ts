import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Heart } from "../heart";
import { createApp } from "./app";

function setup() {
  const notifier = {
    inbox: vi.fn((_query: unknown) => ({ items: [], next: null })),
    get: vi.fn((id: string) => (id === "n-1" ? { id } : null)),
    markOneRead: vi.fn((id: string) => id === "n-1"),
    markRead: vi.fn(),
  };
  const { app } = createApp({
    heart: { notifier } as unknown as Heart,
    settings: {} as never,
    passkeys: {} as never,
    uiDist: join(tmpdir(), "no-ui"),
    settingsRepo: tmpdir(),
    authDisabled: true,
  });
  return { notifier, app };
}

describe("the inbox API", () => {
  it("passes the picked filters and page to the notifier", async () => {
    const t = setup();
    const r = await t.app.request("/api/inbox?kind=failures&state=unread&project=app&before=c&limit=5");
    expect(r.status).toBe(200);
    expect(t.notifier.inbox).toHaveBeenCalledWith({
      kind: "failures",
      state: "unread",
      project: "app",
      before: "c",
      limit: 5,
    });
  });

  it("rejects a filter that does not exist", async () => {
    const t = setup();
    expect((await t.app.request("/api/inbox?kind=nope")).status).toBe(400);
    expect((await t.app.request("/api/inbox?limit=1000")).status).toBe(400);
    expect(t.notifier.inbox).not.toHaveBeenCalled();
  });

  it("answers one notification, or 404", async () => {
    const t = setup();
    expect(await (await t.app.request("/api/notifications/n-1")).json()).toEqual({ id: "n-1" });
    expect((await t.app.request("/api/notifications/n-2")).status).toBe(404);
  });

  it("marks one notification read without marking the rest", async () => {
    const t = setup();
    expect((await t.app.request("/api/notifications/n-1/read", { method: "POST" })).status).toBe(200);
    expect((await t.app.request("/api/notifications/n-2/read", { method: "POST" })).status).toBe(404);
    expect(t.notifier.markRead).not.toHaveBeenCalled();
  });
});

import { tmpdir } from "node:os";
import { join } from "node:path";
import { type CardStatus, RuntimeHealthResponse } from "@boros/shared";
import { describe, expect, it } from "vitest";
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

describe("GET /api/runtimes/health", () => {
  const tool = {
    runtime: "claude",
    enabled: true,
    state: "ready",
    loggedIn: true,
    isolated: true,
    version: "1.0.0",
    detail: "found",
    models: ["opus"],
  };
  const app = (authDisabled: boolean) =>
    createApp({
      heart: { runtimeHealth: async () => [tool] } as unknown as Heart,
      settings: {} as never,
      passkeys: { valid: () => false } as never,
      uiDist: join(tmpdir(), "no-ui"),
      settingsRepo: tmpdir(),
      authDisabled,
    }).app;

  it("answers every tool's health", async () => {
    const r = await app(true).request("/api/runtimes/health");
    expect(r.status).toBe(200);
    expect(RuntimeHealthResponse.parse(await r.json())).toEqual({ tools: [tool] });
  });

  it("is closed without a passkey session", async () => {
    expect((await app(false).request("/api/runtimes/health")).status).toBe(401);
  });
});

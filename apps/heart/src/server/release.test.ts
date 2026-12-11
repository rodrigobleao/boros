import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Heart } from "../heart";
import { createApp } from "./app";

const TOKEN = "a".repeat(64);

function setup(elevated: boolean) {
  const recorded: string[] = [];
  const heart = {
    requestMajorRelease: vi.fn(async () => {
      recorded.push("v1.0.0");
      return "boros releases v1.0.0 once main is green; the digest records it.";
    }),
  };
  const { app } = createApp({
    heart: heart as unknown as Heart,
    settings: {} as never,
    passkeys: { valid: () => true, elevated: () => elevated } as never,
    uiDist: join(tmpdir(), "no-ui"),
    settingsRepo: tmpdir(),
    cliToken: TOKEN,
  });
  const post = (path: string, headers: Record<string, string>) =>
    app.request(path, { method: "POST", headers: { "content-type": "application/json", ...headers } });
  return { heart, recorded, post };
}

describe("the major release, only on the user's command (HEART-110)", () => {
  it("runs `boros release major` with the CLI token", async () => {
    const t = setup(false);
    const r = await t.post("/api/cli/release/major", { authorization: `Bearer ${TOKEN}` });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ reply: expect.stringContaining("v1.0.0") });
    expect(t.recorded).toEqual(["v1.0.0"]);
  });

  it("refuses the CLI endpoint without the token", async () => {
    const t = setup(true);
    const r = await t.post("/api/cli/release/major", {});
    expect(r.status).toBe(401);
    expect(t.recorded).toEqual([]);
  });

  it("answers the app's button 403 without Face ID, and records nothing", async () => {
    const t = setup(false);
    const r = await t.post("/api/release/major", { cookie: "boros_session=x" });
    expect(r.status).toBe(403);
    expect(await r.json()).toMatchObject({ elevation: true });
    expect(t.heart.requestMajorRelease).not.toHaveBeenCalled();
    expect(t.recorded).toEqual([]);
  });

  it("asks for the major from the app's button after Face ID", async () => {
    const t = setup(true);
    const r = await t.post("/api/release/major", { cookie: "boros_session=x" });
    expect(r.status).toBe(200);
    expect(t.recorded).toEqual(["v1.0.0"]);
  });

  it("says why when boros cannot release", async () => {
    const t = setup(true);
    t.heart.requestMajorRelease.mockRejectedValueOnce(new Error("no GitHub access"));
    const r = await t.post("/api/release/major", { cookie: "boros_session=x" });
    expect(r.status).toBe(409);
    expect(await r.json()).toEqual({ error: "no GitHub access" });
  });
});

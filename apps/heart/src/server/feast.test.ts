import { join } from "node:path";
import type { FeastState } from "@boros/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setup as heartSetup, report, stopHeart } from "../../test/heart-setup";
import { createApp } from "./app";

afterEach(stopHeart);

/** The app over a real heart that is still recovering from its restart: no tick can finish. */
function recoveringHeart() {
  const env = heartSetup({ respond: () => report("done", { lessons: [] }) });
  vi.spyOn(env.heart.sessions, "reattach").mockReturnValue(new Promise(() => {}));
  void env.heart.recover();
  const { app } = createApp({
    heart: env.heart,
    settings: env.settings,
    passkeys: { valid: () => true, elevated: () => false } as never,
    uiDist: join(env.root, "no-ui"),
    settingsRepo: env.paths.settingsRepo,
    authDisabled: true,
  });
  const feast = async () => (await (await app.request("/api/feast")).json()) as FeastState;
  return { env, feast, app };
}

describe("GET /api/feast right after a restart", () => {
  it("answers with no update line while recovery has not finished", async () => {
    const { feast } = recoveringHeart();
    expect((await feast()).update).toBeNull();
  });

  it("lists each project's state", async () => {
    const { env, feast } = recoveringHeart();
    env.heart.economy.setEat("app", "eating", null);
    expect((await feast()).projects).toMatchObject([{ project: "app", state: "eating", running: [] }]);
  });

  it("still shows a batched update with its time", async () => {
    const { env, feast } = recoveringHeart();
    const applyAt = Date.parse("2026-12-11T14:05:00Z");
    vi.spyOn(env.heart.updater, "batch").mockReturnValue({ since: applyAt - 60_000, applyAt, merges: 3 });
    expect((await feast()).update).toEqual({
      state: "batched",
      applyAt: "2026-12-11T14:05:00.000Z",
      merges: 3,
    });
  });

  it("still shows a draining update with its deadline", async () => {
    const { env, feast } = recoveringHeart();
    const deadline = Date.parse("2026-12-11T14:15:00Z");
    vi.spyOn(env.heart.updater, "drain").mockReturnValue({ since: deadline - 600_000, deadline });
    expect((await feast()).update).toEqual({
      state: "draining",
      applyAt: "2026-12-11T14:15:00.000Z",
      merges: 0,
    });
  });
});

describe("self-consumption on the Feast", () => {
  it("shows the self-consumption mode and why nothing starts", async () => {
    const { env, feast } = recoveringHeart();
    expect((await feast()).selfConsumption).toEqual({
      mode: "off",
      reason: "self-consumption is off: cards start only through eat and bite",
    });
    env.settings.update({ selfConsumption: { mode: "on" } });
    expect((await feast()).selfConsumption.mode).toBe("on");
  });

  it("no longer serves /api/feast/today", async () => {
    const { app } = recoveringHeart();
    const res = await app.request("/api/feast/today", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ on: true }),
    });
    expect(res.status).toBe(404);
  });
});

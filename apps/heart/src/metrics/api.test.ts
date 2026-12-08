import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { Db } from "../db/database";
import { DigestService } from "../digest/digest";
import type { Heart } from "../heart";
import { createApp } from "../server/app";

const NOW = new Date("2026-12-08T12:00:00.000Z");
const CLI_TOKEN = "a".repeat(64);

/** The app over a real digest service; only the project "app" exists, and its card APP-1 awaits approval. */
function setup() {
  const digest = new DigestService({
    db: new Db(":memory:"),
    settings: () => {
      throw new Error("not used");
    },
    projects: () => ["app"],
    sources: async () => ({ decisions: [], actions: [], stuck: [], idle: [], quota: [] }),
    send: () => {},
    now: () => NOW,
  });
  const recordTap = vi.spyOn(digest, "recordTap");
  const heart = {
    digest,
    projects: {
      get: (slug: string) => {
        if (slug !== "app") throw new Error(`no project ${slug}`);
        return { slug };
      },
    },
    runner: {
      approve: (_project: string, card: string) => card === "APP-1",
      pendingWrites: () => [{ id: "w-1", project: "app", card: "APP-2" }],
      pendingScopes: () => [],
    },
    confirmation: () => "tap",
    retryCard: async (_project: string, card: string) => {
      if (card !== "APP-3") throw new Error(`${card} is not blocked`);
    },
    approveAction: async () => {},
    rejectAction: () => {},
  };
  const { app } = createApp({
    heart: heart as unknown as Heart,
    settings: {} as never,
    passkeys: {} as never,
    uiDist: join(tmpdir(), "no-ui"),
    settingsRepo: tmpdir(),
    authDisabled: true,
    cliToken: CLI_TOKEN,
  });
  const post = (path: string) => app.request(path, { method: "POST" });
  const cliRetry = (card: string) =>
    app.request("/api/cli/retry", {
      method: "POST",
      headers: { authorization: `Bearer ${CLI_TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ project: "app", card }),
    });
  return { app, digest, recordTap, post, cliRetry };
}

describe("the flow metrics API", () => {
  it("answers the numbers the digest shows", async () => {
    const t = setup();
    const r = await t.app.request("/api/projects/app/metrics");
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual((await t.digest.view("app")).flow);
  });

  it("answers 404 for a project that does not exist", async () => {
    const t = setup();
    expect((await t.app.request("/api/projects/nope/metrics")).status).toBe(404);
  });

  it("counts an approval only when a card was waiting for it", async () => {
    const t = setup();
    await t.post("/api/cards/app/APP-9/approve");
    await t.post("/api/cards/app/APP-1/approve");
    expect(t.recordTap.mock.calls).toEqual([["app", "APP-1", "approval"]]);
  });

  it("counts a retry from the app, but not a refused one", async () => {
    const t = setup();
    expect((await t.post("/api/cards/app/APP-9/retry")).status).toBe(400);
    expect((await t.post("/api/cards/app/APP-3/retry")).status).toBe(200);
    expect(t.recordTap.mock.calls).toEqual([["app", "APP-3", "retry"]]);
  });

  it("counts a retry from the CLI, but not a refused one", async () => {
    const t = setup();
    expect((await t.cliRetry("APP-9")).status).toBe(400);
    expect((await t.cliRetry("APP-3")).status).toBe(200);
    expect(t.recordTap.mock.calls).toEqual([["app", "APP-3", "retry"]]);
  });

  it("counts an answer to a card's write request, approved or refused", async () => {
    const t = setup();
    await t.post("/api/actions/w-1/approve");
    await t.post("/api/actions/w-1/reject");
    await t.post("/api/actions/head-action/approve");
    expect(t.recordTap.mock.calls).toEqual([
      ["app", "APP-2", "answer"],
      ["app", "APP-2", "answer"],
    ]);
  });
});

import { join } from "node:path";
import { Card, CardStory } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, newCard, report, setup, stopHeart } from "../../test/heart-setup";
import { createApp } from "../server/app";

afterEach(stopHeart);

function board() {
  const t = setup({
    respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
    writes: { "src/a.ts": "a\n" },
  });
  const { app } = createApp({
    heart: t.heart,
    settings: t.settings,
    passkeys: {} as never,
    uiDist: join(t.code, "no-ui"),
    settingsRepo: t.code,
    authDisabled: true,
  });
  const project = t.heart.projects.get("app");
  const get = async (path: string) => {
    const r = await app.request(path);
    return { status: r.status, body: (await r.json()) as unknown };
  };
  return { ...t, project, get };
}

describe("the card story endpoint (ADR 0088)", () => {
  it("returns the story of a card that ran, validated by the schema", async () => {
    const t = board();
    await t.backend.createCard(
      t.project,
      Card.parse({ ...newCard("APP-1"), project: "app", status: "ready", createdAt: "2026-12-08T00:00:00Z" }),
    );
    await t.heart.cards(t.project);
    expect(await t.heart.command("app", "bite", "APP-1")).toMatch(/^Next:/);
    await t.heart.idle();

    const res = await t.get("/api/cards/app/APP-1/story");
    expect(res.status).toBe(200);
    const story = CardStory.parse(res.body);
    expect(story.card).toBe("APP-1");
    expect(story.statusChanges.map((c) => c.to)).toContain("in_progress");
    expect(story.attempts.length).toBeGreaterThan(0);
    expect(story.phases.length).toBeGreaterThan(0);
  });

  it("answers 404 naming the card for an unknown card", async () => {
    const t = board();
    const res = await t.get("/api/cards/app/APP-99/story");
    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).toContain("APP-99");
  });

  it("answers 404 naming the project for an unknown project", async () => {
    const t = board();
    const res = await t.get("/api/cards/nope/APP-1/story");
    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).toContain("nope");
  });
});

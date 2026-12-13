import { join } from "node:path";
import { Card, CardTimeline } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, newCard, replaceHeart, report, setup, stopHeart } from "../../test/heart-setup";
import { Heart } from "../heart";
import { createApp } from "../server/app";

afterEach(stopHeart);

function board(fang: () => string = () => report("done")) {
  const t = setup({
    respond: (opts) => (opts.level === "investigator" ? approve : fang()),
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
  const seed = async (id: string) => {
    await t.backend.createCard(
      project,
      Card.parse({ ...newCard(id), project: "app", status: "ready", createdAt: "2026-12-08T00:00:00Z" }),
    );
    await t.heart.cards(project);
  };
  const get = async (path: string) => {
    const r = await app.request(path);
    return { status: r.status, body: (await r.json()) as unknown };
  };
  return { ...t, project, seed, get };
}

describe("the card timeline endpoint (ADR 0072)", () => {
  it("returns the phases of a card that ran, in time order, validated by the schema", async () => {
    const t = board();
    await t.seed("APP-1");
    expect(await t.heart.command("app", "bite", "APP-1")).toMatch(/^Next:/);
    await t.heart.idle();

    const res = await t.get("/api/cards/app/APP-1/timeline");
    expect(res.status).toBe(200);
    const timeline = CardTimeline.parse(res.body);
    const phases = timeline.attempts.flatMap((a) => a.phases);
    expect(phases.length).toBeGreaterThan(0);
    expect(phases.map((p) => p.start)).toEqual([...phases.map((p) => p.start)].sort());
    expect(phases.find((p) => p.status === "in_progress")).toMatchObject({ kind: "working" });
    expect(timeline.totals.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("shows the interview of a card with its head's runtime, model and tokens", async () => {
    const t = board();
    await t.seed("APP-1");
    t.heart.d.db.run(
      `INSERT INTO sessions (id, project, kind, state, title, card_id, runtime, tier, role, started_at, ended_at)
       VALUES ('h1', 'app', 'head', 'ended', 't', NULL, 'claude', 'reasoning', 'head',
               '2026-12-08T01:00:00.000Z', '2026-12-08T01:10:00.000Z')`,
    );
    t.heart.d.db.run(
      "INSERT INTO head_chats (session_id, project, kind, card_id, created_at) VALUES ('h1', 'app', 'card', 'APP-1', '2026-12-08T01:00:00.000Z')",
    );
    t.heart.d.db.run(
      `INSERT INTO llm_calls (semconv_version, at, provider, runtime, request_model, input_tokens, output_tokens,
         cache_read_input_tokens, cache_creation_input_tokens, cache_creation_1h_input_tokens, web_search_requests,
         project, card_id, session_id, phase, attempt, source, cost_usd, price_table_version)
       VALUES ('v', '2026-12-08T01:05:00.000Z', 'anthropic', 'claude', 'opus', 100, 20, 0, 0, 0, 0,
               'app', 'APP-1', 'h1', 'interview', 1, 'call', 0.5, 'v')`,
    );
    const timeline = CardTimeline.parse((await t.get("/api/cards/app/APP-1/timeline")).body);
    const phase = timeline.attempts.flatMap((a) => a.phases).find((p) => p.sessions.includes("h1"));
    expect(phase).toMatchObject({
      kind: "working",
      runtime: "claude",
      model: "opus",
      tokens: { input: 100, output: 20 },
      end: "2026-12-08T01:10:00.000Z",
    });
  });

  it("keeps an open phase across a restart and ends it with the next recorded event", async () => {
    const t = board();
    await t.seed("APP-1");
    const status = (h: Heart, from: "ready" | "in_progress", to: "in_progress" | "review") =>
      h.events.append({
        kind: "card.status_changed",
        project: "app",
        card: "APP-1",
        actor: "heart",
        data: { from, to },
      });
    status(t.heart, "ready", "in_progress");

    // A heart started again over the same database reads the open phase.
    stopHeart();
    const restarted = new Heart({ ...t.heart.d });
    replaceHeart(restarted);
    const { app } = createApp({
      heart: restarted,
      settings: t.settings,
      passkeys: {} as never,
      uiDist: join(t.code, "no-ui"),
      settingsRepo: t.code,
      authDisabled: true,
    });
    const read = async () =>
      CardTimeline.parse(await (await app.request("/api/cards/app/APP-1/timeline")).json());
    const open = await read();
    expect(open.attempts[0]?.phases.at(-1)).toMatchObject({ status: "in_progress", end: null });

    status(restarted, "in_progress", "review");
    const phases = (await read()).attempts.flatMap((a) => a.phases);
    expect(phases.find((p) => p.status === "in_progress")?.end).not.toBeNull();
    expect(phases.at(-1)).toMatchObject({ status: "review", end: null });
  });

  it("answers 404 naming the project for an unknown project", async () => {
    const t = board();
    const res = await t.get("/api/cards/nope/APP-1/timeline");
    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).toContain("nope");
  });

  it("answers 404 naming the card for an unknown card", async () => {
    const t = board();
    const res = await t.get("/api/cards/app/APP-99/timeline");
    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).toContain("APP-99");
  });
});

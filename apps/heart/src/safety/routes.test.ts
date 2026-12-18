import { tmpdir } from "node:os";
import { join } from "node:path";
import { SafetyState } from "@boros/shared";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import type { Heart } from "../heart";
import { createApp } from "../server/app";
import { safetyRoutes } from "./routes";
import { Safety } from "./safety";

function api() {
  const kv = new Map<string, string>();
  const safety = new Safety({
    kv: { get: (k) => kv.get(k) ?? null, set: (k, v) => void kv.set(k, v) },
    now: () => new Date("2026-12-10T10:00:00Z"),
    settings: () => ({
      breakers: {
        codeFailureCards: 3,
        sameFailureCards: 2,
        windowMinutes: 60,
        coolDownMinutes: 30,
        maxCoolDownMinutes: 240,
      },
    }),
    projects: () => ["app", "web"],
    running: () => [],
    abort: () => {},
    eating: () => false,
    resumeEat: () => {},
    record: () => {},
    notify: () => {},
    changed: () => {},
  });
  const app = new Hono();
  safetyRoutes(app, { safety: () => safety, hasProject: (slug) => slug === "app" || slug === "web" });
  const post = (path: string, body?: unknown) =>
    app.request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body ?? {}),
    });
  const state = async () => SafetyState.parse(await (await app.request("/api/safety")).json());
  return { safety, post, state };
}

const TOKEN = "a".repeat(64);

/** The heart's real app with the CLI token, over a partial heart holding only the safety and the projects. */
function cliApp() {
  const kv = new Map<string, string>();
  const notes: Array<{ project: string; title: string; detail: string }> = [];
  const safety = new Safety({
    kv: { get: (k) => kv.get(k) ?? null, set: (k, v) => void kv.set(k, v) },
    now: () => new Date("2026-12-10T10:00:00Z"),
    settings: () => ({
      breakers: {
        codeFailureCards: 3,
        sameFailureCards: 2,
        windowMinutes: 60,
        coolDownMinutes: 30,
        maxCoolDownMinutes: 240,
      },
    }),
    projects: () => ["app", "web"],
    running: () => [],
    abort: () => {},
    eating: () => false,
    resumeEat: () => {},
    record: (project, note) => void notes.push({ project, title: note.title, detail: note.detail }),
    notify: () => {},
    changed: () => {},
  });
  const heart = { safety, projects: { list: () => [{ slug: "app" }, { slug: "web" }] } };
  const { app } = createApp({
    heart: heart as unknown as Heart,
    settings: {} as never,
    passkeys: { valid: () => false, elevated: () => false } as never,
    uiDist: join(tmpdir(), "no-ui"),
    settingsRepo: tmpdir(),
    cliToken: TOKEN,
  });
  const close = (project: string, token: string | null = TOKEN) =>
    app.request("/api/cli/breaker/close", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ project }),
    });
  const openWeb = () => {
    for (const card of ["A-1", "A-2", "A-3"])
      safety.verdict(
        "web",
        { id: card, repo: "web" },
        { kind: "code", failing: [card], signature: card, startedAt: null },
      );
  };
  return { safety, notes, close, openWeb };
}

describe("boros breaker close (POST /api/cli/breaker/close)", () => {
  it("closes the project's breaker with the CLI token and records it in the digest", async () => {
    const t = cliApp();
    t.openWeb();
    const res = await t.close("web");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ reply: expect.stringMatching(/web is closed/) });
    expect(t.safety.breakers.view("web").state).toBe("closed");
    expect(t.notes.at(-1)).toEqual({
      project: "web",
      title: "Circuit breaker closed",
      detail: "closed by hand. Cards start again.",
    });
  });

  it("refuses to close a breaker without the CLI token", async () => {
    const t = cliApp();
    t.openWeb();
    expect((await t.close("web", null)).status).toBe(401);
    expect((await t.close("web", "b".repeat(64))).status).toBe(401);
    expect(t.safety.breakers.view("web").state).toBe("open");
  });

  it("answers 404 for an unknown project", async () => {
    const t = cliApp();
    expect((await t.close("nope")).status).toBe(404);
  });
});

describe("the safety API", () => {
  it("GET /api/safety returns the global and per-project kill state and each project's breaker", async () => {
    const { safety, post, state } = api();
    expect(
      (await post("/api/safety/kill", { project: "app", engaged: true, reason: "bad deploy" })).status,
    ).toBe(200);
    for (const card of ["A-1", "A-2", "A-3"])
      safety.verdict(
        "web",
        { id: card, repo: "web" },
        { kind: "code", failing: [card], signature: card, startedAt: null },
      );
    expect(await state()).toEqual({
      global: null,
      projects: [
        {
          project: "app",
          kill: { at: "2026-12-10T10:00:00.000Z", reason: "bad deploy" },
          breaker: { state: "closed", cause: null, openedAt: null, halfOpenAt: null, trial: null },
        },
        {
          project: "web",
          kill: null,
          breaker: {
            state: "open",
            cause: expect.stringContaining("code failures on 3 cards"),
            openedAt: "2026-12-10T10:00:00.000Z",
            halfOpenAt: "2026-12-10T10:30:00.000Z",
            trial: null,
          },
        },
      ],
    });
  });

  it("POST /api/safety/breakers/:project/close closes a breaker by hand", async () => {
    const { safety, post, state } = api();
    for (const card of ["A-1", "A-2", "A-3"])
      safety.verdict(
        "web",
        { id: card, repo: "web" },
        { kind: "code", failing: [card], signature: card, startedAt: null },
      );
    const res = await post("/api/safety/breakers/web/close");
    expect(await res.json()).toMatchObject({ reply: expect.stringMatching(/is closed/) });
    expect((await state()).projects[1]?.breaker.state).toBe("closed");
    expect((await post("/api/safety/breakers/nope/close")).status).toBe(404);
  });

  it("the CLI's kill and revive engage and release the global or a project's kill switch", async () => {
    const { post, state } = api();
    await post("/api/cli/kill", {});
    expect((await state()).global).toMatchObject({ reason: "engaged with `boros kill`" });
    await post("/api/cli/kill", { project: "web" });
    expect((await state()).projects[1]?.kill).not.toBeNull();
    await post("/api/cli/revive", {});
    expect((await state()).global).toBeNull();
    const revived = await post("/api/cli/revive", { project: "web" });
    expect(await revived.json()).toMatchObject({ reply: expect.stringMatching(/released for web/) });
    expect((await state()).projects[1]?.kill).toBeNull();
  });

  it("refuses a kill request it cannot read", async () => {
    const { post } = api();
    expect((await post("/api/safety/kill", { engaged: "yes" })).status).toBe(400);
    expect((await post("/api/cli/kill", { project: "nope" })).status).toBe(404);
  });
});

import { readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Card } from "@boros/shared";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { tempDir } from "../../test/temp";
import { MemoryBackend } from "../core/backend";
import { Db } from "../db/database";
import { Heart } from "../heart";
import { page } from "../inspector/page";
import { inspectorToolNames, inspectorTools } from "../inspector/registry";
import type { InspectorContext, InspectorTool } from "../inspector/types";
import { borosPaths } from "../paths";
import { FakeAdapter } from "../runtimes/fake";
import { SettingsStore } from "../settings/store";
import { createApp } from "./app";
import { ensureCliToken } from "./cli-token";

const TOKEN = "a".repeat(64);

function fakeHeart() {
  const sessions = [
    { id: "head-1", kind: "head", state: "waiting_user", cardId: null },
    { id: "fang-1", kind: "fang", state: "waiting_user", cardId: "APP-1" },
  ];
  const said: Array<{ sessionId: string; text: string }> = [];
  const heart = {
    command: vi.fn(
      async (_p: string | null, command: string, arg?: string) => `did ${command}${arg ? ` ${arg}` : ""}`,
    ),
    head: vi.fn(() => ({ id: "head-1" })),
    chat: vi.fn(async (sessionId: string, text: string) => {
      said.push({ sessionId, text });
    }),
    retryCard: vi.fn(async () => ({ branch: "b", found: true })),
    cardRefId: vi.fn(async (_project: string, ref: string) => {
      if (ref === "#12")
        throw new Error("app: #12 is ambiguous: web#12 and api#12; name the repository (repo#12)");
      return ref === "#1" ? "APP-1" : ref;
    }),
    inspectorTools: vi.fn((_project: string | null): InspectorTool[] => [
      ...inspectorTools({} as InspectorContext),
      {
        name: "fake_long",
        description: "A long answer",
        input: z.object({ n: z.number().int(), cursor: z.string().optional() }),
        handler: async (raw) => {
          const { n, cursor } = z.object({ n: z.number(), cursor: z.string().optional() }).parse(raw);
          return page(`${"x".repeat(n)} token sk-ant-api03-${"a".repeat(40)}`, cursor);
        },
      },
    ]),
    resumeQuota: vi.fn(async (project: string) => `resumed ${project}`),
    switchSelfConsumption: vi.fn(async (mode: string) => `self-consumption ${mode}`),
    sessions: {
      list: () => sessions,
      messages: (id: string) =>
        id === "head-1" && said.length > 0
          ? [
              { role: "user", text: said.at(-1)?.text ?? "" },
              { role: "assistant", text: "head answer" },
            ]
          : [],
    },
  };
  return { heart, said };
}

function setup(passkeyValid = false) {
  const { heart, said } = fakeHeart();
  const { app } = createApp({
    heart: heart as unknown as Heart,
    settings: {} as never,
    passkeys: { valid: () => passkeyValid, elevated: () => false } as never,
    uiDist: join(tmpdir(), "no-ui"),
    settingsRepo: tmpdir(),
    cliToken: TOKEN,
  });
  const call = (path: string, body?: unknown, headers: Record<string, string> = {}) =>
    app.request(path, {
      method: body === undefined ? "GET" : "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  return { app, heart, said, call };
}

describe("local CLI control", () => {
  it("runs eat with the local token", async () => {
    const t = setup();
    const r = await t.call("/api/cli/command", { project: "app", command: "eat" });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ reply: "did eat" });
  });

  it("runs lick all over a lane of the backlog with the local token", async () => {
    const t = setup();
    const r = await t.call("/api/cli/command", { project: "app", command: "lick", arg: "all long-term" });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ reply: "did lick all long-term" });
  });

  it("refuses a request without the token, or with a wrong one", async () => {
    const t = setup();
    const none = await t.app.request("/api/cli/command", {
      method: "POST",
      body: JSON.stringify({ project: "app", command: "eat" }),
    });
    expect(none.status).toBe(401);
    const wrong = await t.call(
      "/api/cli/command",
      { project: "app", command: "eat" },
      {
        authorization: `Bearer ${"b".repeat(64)}`,
      },
    );
    expect(wrong.status).toBe(401);
    expect(t.heart.command).not.toHaveBeenCalled();
  });

  it("refuses requests that came through a proxy, even with the token", async () => {
    const t = setup();
    const r = await t.call(
      "/api/cli/command",
      { project: "app", command: "eat" },
      { "x-forwarded-for": "1.2.3.4" },
    );
    expect(r.status).toBe(401);
  });

  it("never runs a command that needs Face ID", async () => {
    const t = setup();
    expect((await t.call("/api/cli/command", { project: "app", command: "shed" })).status).toBe(400);
    expect(t.heart.command).not.toHaveBeenCalled();
  });

  it("opens no other endpoint to the token", async () => {
    const t = setup();
    expect((await t.call("/api/state")).status).toBe(401);
    expect((await t.call("/api/actions/x/approve", {})).status).toBe(401);
  });

  it("is closed to a passkey session: the token is the only way in", async () => {
    const t = setup(true);
    const r = await t.app.request("/api/cli/command", {
      method: "POST",
      body: JSON.stringify({ project: "app", command: "eat" }),
    });
    expect(r.status).toBe(401);
  });

  it("tells the project's head something and returns what it answered", async () => {
    const t = setup();
    const r = await t.call("/api/cli/say", { project: "app", text: "create the ADR card" });
    expect(t.said).toEqual([{ sessionId: "head-1", text: "create the ADR card" }]);
    expect(await r.json()).toEqual({ reply: "head answer" });
  });

  it("answers the fang of a card", async () => {
    const t = setup();
    expect((await t.call("/api/cli/reply", { project: "app", card: "APP-1", text: "continue" })).status).toBe(
      200,
    );
    expect(t.said).toEqual([{ sessionId: "fang-1", text: "continue" }]);
    expect((await t.call("/api/cli/reply", { project: "app", card: "APP-9", text: "x" })).status).toBe(404);
  });

  it("answers the fang of a card named by #<number>", async () => {
    const t = setup();
    expect((await t.call("/api/cli/reply", { project: "app", card: "#1", text: "go on" })).status).toBe(200);
    expect(t.said).toEqual([{ sessionId: "fang-1", text: "go on" }]);
  });

  it("refuses to answer a fang named by an ambiguous #<number>, with the reason", async () => {
    const t = setup();
    const r = await t.call("/api/cli/reply", { project: "app", card: "#12", text: "x" });
    expect(r.status).toBe(404);
    expect(await r.json()).toEqual({
      error: "app: #12 is ambiguous: web#12 and api#12; name the repository (repo#12)",
    });
    expect(t.said).toEqual([]);
  });

  it("retries a blocked card", async () => {
    const t = setup();
    expect((await t.call("/api/cli/retry", { project: "app", card: "APP-1" })).status).toBe(200);
    expect(t.heart.retryCard).toHaveBeenCalledWith("app", "APP-1", "Retried from the CLI.");
  });

  it("ends every quota pause of a project", async () => {
    const t = setup();
    const r = await t.call("/api/cli/resume", { project: "app" });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ reply: "resumed app" });
    expect(t.heart.resumeQuota).toHaveBeenCalledWith("app");
    expect((await t.call("/api/cli/resume", {})).status).toBe(400);
  });
});

describe("POST /api/cli/self-consumption", () => {
  it("switches self-consumption through the heart, and refuses a mode that is neither on nor off", async () => {
    const t = setup();
    const r = await t.call("/api/cli/self-consumption", { mode: "off", reason: "watching the quota" });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ reply: "self-consumption off" });
    expect(t.heart.switchSelfConsumption).toHaveBeenCalledWith("off", "watching the quota");
    expect((await t.call("/api/cli/self-consumption", { mode: "sometimes" })).status).toBe(400);
    expect(t.heart.switchSelfConsumption).toHaveBeenCalledTimes(1);
  });
});

describe("POST /api/cli/inspect", () => {
  it("lists every registered tool with arguments from its input schema", async () => {
    const t = setup();
    const r = await t.call("/api/cli/inspect", {});
    expect(r.status).toBe(200);
    const { tools } = (await r.json()) as {
      tools: Array<{ name: string; description: string; arguments: Record<string, unknown> }>;
    };
    expect(tools.map((x) => x.name)).toEqual([...inspectorToolNames(), "fake_long"]);
    const long = tools.find((x) => x.name === "fake_long");
    expect(long?.description).toBe("A long answer");
    expect(Object.keys(long?.arguments ?? {})).toEqual(["n", "cursor"]);
  });

  it("runs a tool with valid args and refuses an unknown tool or invalid args with a 400", async () => {
    const t = setup();
    const ok = await t.call("/api/cli/inspect", { tool: "fake_long", args: { n: 5 } });
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { output: string }).output).toContain("xxxxx");
    const unknown = await t.call("/api/cli/inspect", { tool: "nope" });
    expect(unknown.status).toBe(400);
    expect(((await unknown.json()) as { error: string }).error).toContain("nope");
    const bad = await t.call("/api/cli/inspect", { tool: "fake_long", args: { n: "many" } });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toContain("n:");
  });

  it("returns a page with the tool's cursor and the next page for it", async () => {
    const t = setup();
    const first = (
      (await (await t.call("/api/cli/inspect", { tool: "fake_long", args: { n: 45_000 } })).json()) as {
        output: string;
      }
    ).output;
    const cursor = /cursor "(\d+)"/.exec(first)?.[1];
    expect(cursor).toBeDefined();
    const next = (
      (await (
        await t.call("/api/cli/inspect", { tool: "fake_long", args: { n: 45_000, cursor } })
      ).json()) as { output: string }
    ).output;
    expect(next).not.toBe(first);
    expect(next.startsWith("x")).toBe(true);
  });

  it("requires the CLI token, refuses a proxied request", async () => {
    const t = setup();
    const none = await t.app.request("/api/cli/inspect", { method: "POST", body: "{}" });
    expect(none.status).toBe(401);
    const proxied = await t.call("/api/cli/inspect", {}, { "x-forwarded-for": "1.2.3.4" });
    expect(proxied.status).toBe(401);
  });
});

describe("POST /api/cli/inspect on a real heart", () => {
  const TOKEN_IN_MESSAGE = `ghp_${"a1B2".repeat(9)}`;

  async function realSetup() {
    const root = tempDir("cli-inspect");
    const paths = borosPaths({
      BOROS_HOME: join(root, "home"),
      BOROS_DEV_ROOT: join(root, "Dev"),
      BOROS_SETTINGS_DIR: join(root, "Dev/boros-settings"),
      BOROS_REPO_DIR: join(import.meta.dirname, "../../../.."),
      BOROS_PREY_DIR: join(import.meta.dirname, "../../test/fixtures/prey"),
      BOROS_CONFIG: join(root, "config.yaml"),
    });
    const settings = new SettingsStore({
      defaultsFile: join(import.meta.dirname, "../../../../brain/defaults.yaml"),
      userFile: join(paths.settingsRepo, "settings.yaml"),
      changelogFile: join(paths.settingsRepo, "changelog.jsonl"),
    });
    const db = new Db(":memory:");
    const backend = new MemoryBackend();
    const project = { slug: "app", name: "App", repos: [{ name: "web", path: "web", github: "o/web" }] };
    const heart = new Heart({
      paths,
      db,
      settings,
      backend,
      adapters: { fake: new FakeAdapter() },
      update: { restart: () => {}, checkEveryMs: Number.POSITIVE_INFINITY },
      agentTempDirs: [],
      now: () => new Date("2026-12-09T12:00:00Z"),
      signals: () => ({ cpu: 0, memory: 0, rateLimitedRecently: false, mergeQueue: 0 }),
    });
    const card = Card.parse({
      id: "APP-1",
      title: "Card APP-1",
      project: "app",
      repo: "web",
      type: "feat",
      risk: "low",
      status: "ready",
      version: "v1",
      priorityCritical: false,
      skills: [],
      dependsOn: [],
      consumes: [],
      produces: [],
      references: [],
      writeScope: ["src/**"],
      tokenBudget: 1000,
      acceptance: ["it works"],
      createdAt: "2026-12-01T00:00:00Z",
    });
    await backend.createCard(project, card);
    db.run(
      "INSERT INTO cards (project, id, status, risk, json, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      "app",
      "APP-1",
      "ready",
      "low",
      JSON.stringify(card),
      "2026-12-08T10:00:00.000Z",
    );
    db.run(
      `INSERT INTO sessions (id, project, kind, state, title, card_id, runtime, tier, role, cost_usd, started_at)
       VALUES ('s-fang-1', 'app', 'fang', 'ended', 't', 'APP-1', 'fake', 'standard', 'fang', 0.5, '2026-12-08T10:00:00Z')`,
    );
    db.run(
      "INSERT INTO messages (id, session_id, role, text, at) VALUES ('m1', 's-fang-1', 'assistant', ?, '2026-12-08T10:00:03Z')",
      `I used the token ${TOKEN_IN_MESSAGE} to push`,
    );
    const { app } = createApp({
      heart,
      settings,
      passkeys: { valid: () => false, elevated: () => false } as never,
      uiDist: join(tmpdir(), "no-ui"),
      settingsRepo: tmpdir(),
      cliToken: TOKEN,
    });
    const call = (body: unknown) =>
      app.request("/api/cli/inspect", {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    return { heart, db, backend, project, call };
  }

  const dump = (db: Db) =>
    JSON.stringify(
      db
        .all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .map((t) => [t.name, db.all(`SELECT * FROM "${t.name}" ORDER BY rowid`)]),
    );

  it("masks a token planted in a session message", async () => {
    const t = await realSetup();
    try {
      const r = await t.call({ tool: "inspect_session_messages", args: { sessionId: "s-fang-1" } });
      expect(r.status).toBe(200);
      const { output } = (await r.json()) as { output: string };
      expect(output).toContain("I used the token");
      expect(output).toContain("[REDACTED GITHUB TOKEN]");
      expect(output).not.toContain(TOKEN_IN_MESSAGE);
    } finally {
      await t.heart.stop();
    }
  });

  it("leaves the database and the card backend unchanged", async () => {
    const t = await realSetup();
    try {
      const before = { db: dump(t.db), cards: JSON.stringify(await t.backend.listCards(t.project)) };
      for (const body of [
        {},
        { tool: "inspect_cards", args: { project: "app" } },
        { tool: "inspect_card", args: { id: "APP-1" } },
        { tool: "inspect_session_messages", args: { sessionId: "s-fang-1" } },
        { tool: "inspect_notifications", args: { since: "2026-12-01T00:00:00Z" } },
      ]) {
        expect((await t.call(body)).status).toBe(200);
      }
      expect(dump(t.db)).toBe(before.db);
      expect(JSON.stringify(await t.backend.listCards(t.project))).toBe(before.cards);
    } finally {
      await t.heart.stop();
    }
  });
});

describe("the CLI token", () => {
  it("is created once, readable only by its owner", () => {
    const file = join(tempDir("token"), "cli-token");
    const token = ensureCliToken(file);
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(ensureCliToken(file)).toBe(token);
    expect(readFileSync(file, "utf8").trim()).toBe(token);
  });
});

describe("POST /api/cli/release/now and /api/release/now (boros#1390)", () => {
  /**
   * An app over a heart whose batch is released once: a second request is answered, never a second release. `session`
   * signs in with a valid passkey session that is never elevated, so a Face ID requirement on the app's endpoint fails.
   */
  function releasing(batched: boolean, session = false) {
    let released = 0;
    let requested = false;
    const releaseNow = vi.fn((_batch?: string) => {
      if (!batched)
        return "Nothing is batched: no patch release waits for its batch window, so nothing starts.";
      if (requested) return "The batched update is already going out: boros opens no other release.";
      requested = true;
      released++;
      return "boros releases the batched update now";
    });
    const { app } = createApp({
      heart: { releaseNow } as unknown as Heart,
      settings: {} as never,
      passkeys: { valid: () => session, elevated: () => false } as never,
      uiDist: join(tmpdir(), "no-ui"),
      settingsRepo: tmpdir(),
      cliToken: TOKEN,
    });
    const post = (path: string, headers: Record<string, string> = {}, body = "{}") =>
      app.request(path, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body,
      });
    return { post, releaseNow, released: () => released };
  }

  it("releases the batch early with the CLI token, and a second request opens no other release", async () => {
    const t = releasing(true);
    const auth = { authorization: `Bearer ${TOKEN}` };
    const first = await t.post("/api/cli/release/now", auth);
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ reply: "boros releases the batched update now" });
    const again = await t.post("/api/cli/release/now", auth);
    expect(await again.json()).toEqual({
      reply: "The batched update is already going out: boros opens no other release.",
    });
    expect(t.released()).toBe(1);
  });

  it("answers that nothing is batched", async () => {
    const t = releasing(false);
    const r = await t.post("/api/cli/release/now", { authorization: `Bearer ${TOKEN}` });
    expect(await r.json()).toEqual({
      reply: "Nothing is batched: no patch release waits for its batch window, so nothing starts.",
    });
    expect(t.released()).toBe(0);
  });

  it("refuses the CLI endpoint without the token", async () => {
    const t = releasing(true);
    expect((await t.post("/api/cli/release/now")).status).toBe(401);
    expect(t.releaseNow).not.toHaveBeenCalled();
  });

  it("takes the app's button from a session, without Face ID, and shares the idempotence", async () => {
    const t = releasing(true, true);
    expect(await (await t.post("/api/release/now")).json()).toEqual({
      reply: "boros releases the batched update now",
    });
    await t.post("/api/release/now");
    expect(t.released()).toBe(1);
  });

  it("passes the batch the button was shown to the heart, and takes no batch from the CLI", async () => {
    const t = releasing(true, true);
    await t.post("/api/release/now", {}, JSON.stringify({ batch: "abc1234" }));
    await t.post("/api/cli/release/now", { authorization: `Bearer ${TOKEN}` }, "");
    expect(t.releaseNow.mock.calls).toEqual([["abc1234"], [undefined]]);
  });

  it("refuses a malformed batch without asking the heart", async () => {
    const t = releasing(true, true);
    expect((await t.post("/api/release/now", {}, JSON.stringify({ batch: 7 }))).status).toBe(400);
    expect((await t.post("/api/release/now", {}, "{not json")).status).toBe(400);
    expect(t.releaseNow).not.toHaveBeenCalled();
  });

  it("refuses the app's endpoint without a session", async () => {
    const t = releasing(true);
    expect((await t.post("/api/release/now")).status).toBe(401);
    expect(t.releaseNow).not.toHaveBeenCalled();
  });
});

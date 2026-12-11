import { readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { tempDir } from "../../test/temp";
import type { Heart } from "../heart";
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
    // APP-1 is the old id of app#1; #9 names nothing; #4 is in two repositories.
    cardId: vi.fn(async (project: string, ref: string) => {
      if (["#1", "app#1", "APP-1"].includes(ref)) return "APP-1";
      if (ref === "#4")
        throw new Error(`${project}: #4 is ambiguous: app#4 and web#4; name the repository (repo#4)`);
      throw new Error(`${project} has no card ${ref}`);
    }),
    resumeQuota: vi.fn(async (project: string) => `resumed ${project}`),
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

  it("names a card by #<number>, repo#<number> or its old id in reply and retry", async () => {
    const t = setup();
    expect((await t.call("/api/cli/reply", { project: "app", card: "#1", text: "a" })).status).toBe(200);
    expect((await t.call("/api/cli/reply", { project: "app", card: "app#1", text: "b" })).status).toBe(200);
    expect(t.said).toEqual([
      { sessionId: "fang-1", text: "a" },
      { sessionId: "fang-1", text: "b" },
    ]);
    expect((await t.call("/api/cli/retry", { project: "app", card: "#1" })).status).toBe(200);
    expect(t.heart.retryCard).toHaveBeenCalledWith("app", "APP-1", "Retried from the CLI.");
  });

  it("rejects an unknown or ambiguous card reference with the reason", async () => {
    const t = setup();
    const unknown = await t.call("/api/cli/retry", { project: "app", card: "#9" });
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toEqual({ error: "app has no card #9" });
    const ambiguous = await t.call("/api/cli/reply", { project: "app", card: "#4", text: "x" });
    expect(ambiguous.status).toBe(404);
    expect(((await ambiguous.json()) as { error: string }).error).toMatch(/#4 is ambiguous: app#4 and web#4/);
    expect(t.heart.retryCard).not.toHaveBeenCalled();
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

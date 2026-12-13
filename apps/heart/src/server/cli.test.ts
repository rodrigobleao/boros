import { readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { tempDir } from "../../test/temp";
import type { Heart } from "../heart";
import { page } from "../inspector/page";
import { inspectorToolNames, inspectorTools } from "../inspector/registry";
import type { InspectorContext, InspectorTool } from "../inspector/types";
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

  it("requires the CLI token, refuses a proxied request and masks secrets in the output", async () => {
    const t = setup();
    const none = await t.app.request("/api/cli/inspect", { method: "POST", body: "{}" });
    expect(none.status).toBe(401);
    const proxied = await t.call("/api/cli/inspect", {}, { "x-forwarded-for": "1.2.3.4" });
    expect(proxied.status).toBe(401);
    const r = await t.call("/api/cli/inspect", { tool: "fake_long", args: { n: 3 } });
    const out = ((await r.json()) as { output: string }).output;
    expect(out).not.toContain("sk-ant-api03-aaaa");
  });

  it("changes no state", async () => {
    const t = setup();
    await t.call("/api/cli/inspect", { tool: "fake_long", args: { n: 3 } });
    expect(t.said).toEqual([]);
    expect(t.heart.chat).not.toHaveBeenCalled();
    expect(t.heart.command).not.toHaveBeenCalled();
    expect(t.heart.retryCard).not.toHaveBeenCalled();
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

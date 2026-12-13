import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { setup as heartSetup, report, stopHeart } from "../../test/heart-setup";
import { createApp } from "./app";

afterEach(stopHeart);

const TOKEN = "c".repeat(64);
const ITEM = { description: "Keep answers short", type: "preference", body: "Be terse." };

function memoryApp() {
  const env = heartSetup({ respond: () => report("done", { lessons: [] }) });
  const { app } = createApp({
    heart: env.heart,
    settings: env.settings,
    passkeys: { valid: () => true, elevated: () => false } as never,
    uiDist: join(env.root, "no-ui"),
    settingsRepo: env.paths.settingsRepo,
    authDisabled: true,
    cliToken: TOKEN,
  });
  const send = (path: string, method: string, body?: unknown, cli = false) =>
    app.request(path, {
      method,
      headers: {
        "content-type": "application/json",
        ...(cli ? { authorization: `Bearer ${TOKEN}` } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return { env, send };
}

describe("memory API", () => {
  it("creates, lists, replaces and removes an item for the UI", async () => {
    const { env, send } = memoryApp();
    expect((await send("/api/memory/global/terse", "PUT", ITEM)).status).toBe(200);
    expect(existsSync(join(env.paths.settingsRepo, "memory/global/terse.md"))).toBe(true);
    const listed = (await (await send("/api/memory", "GET")).json()) as { global: Array<{ name: string }> };
    expect(listed.global.map((i) => i.name)).toEqual(["terse"]);
    await send("/api/memory/global/terse", "PUT", { ...ITEM, body: "Be very terse." });
    expect(readFileSync(join(env.paths.settingsRepo, "memory/global/terse.md"), "utf8")).toContain(
      "Be very terse.",
    );
    expect((await send("/api/memory/global/terse", "DELETE")).status).toBe(200);
    expect(existsSync(join(env.paths.settingsRepo, "memory/global/terse.md"))).toBe(false);
  });

  it("lists a project's items apart from the global ones", async () => {
    const { send } = memoryApp();
    await send("/api/memory/project:app/no-merge", "PUT", { ...ITEM, type: "rule" });
    const listed = (await (await send("/api/memory", "GET")).json()) as {
      global: unknown[];
      projects: Array<{ project: string; items: Array<{ name: string }> }>;
    };
    expect(listed.global).toEqual([]);
    expect(listed.projects.map((p) => [p.project, p.items.map((i) => i.name)])).toEqual([
      ["app", ["no-merge"]],
    ]);
  });

  it("serves the same routes to the CLI token and closes them without it", async () => {
    const { send } = memoryApp();
    expect((await send("/api/cli/memory/global/terse", "PUT", ITEM)).status).toBe(401);
    expect((await send("/api/cli/memory/global/terse", "PUT", ITEM, true)).status).toBe(200);
    const listed = (await (await send("/api/cli/memory", "GET", undefined, true)).json()) as {
      global: unknown[];
    };
    expect(listed.global).toHaveLength(1);
    expect((await send("/api/cli/memory/global/terse", "DELETE", undefined, true)).status).toBe(200);
  });

  it("rejects an invalid name, scope, type or body", async () => {
    const { send } = memoryApp();
    expect((await send("/api/memory/global/Bad_Name", "PUT", ITEM)).status).toBe(400);
    expect((await send("/api/memory/everywhere/terse", "PUT", ITEM)).status).toBe(400);
    expect((await send("/api/memory/global/terse", "PUT", { ...ITEM, type: "mood" })).status).toBe(400);
    expect((await send("/api/memory/global/terse", "PUT", { ...ITEM, body: "" })).status).toBe(400);
    expect((await send("/api/memory/global/terse", "PUT", { ...ITEM, extra: 1 })).status).toBe(400);
  });

  it("answers 400 when deleting an item that does not exist", async () => {
    const { send } = memoryApp();
    expect((await send("/api/memory/global/ghost", "DELETE")).status).toBe(400);
  });

  it("records a change made through the API in the digest", async () => {
    const { env, send } = memoryApp();
    await send("/api/memory/project:app/no-merge", "PUT", ITEM);
    const digest = await env.heart.digestOf("app");
    expect(JSON.stringify(digest)).toContain("no-merge");
  });

  it("saves an item proposed by the daily review with its source message and lists it in the digest", async () => {
    const { env } = memoryApp();
    env.heart.proposeMemory("project:app", { name: "use-pnpm", ...ITEM, type: "rule" }, "msg-42");
    const file = readFileSync(join(env.paths.settingsRepo, "memory/projects/app/use-pnpm.md"), "utf8");
    expect(file).toContain("msg-42");
    expect(JSON.stringify(await env.heart.digestOf("app"))).toContain("use-pnpm");
  });
});

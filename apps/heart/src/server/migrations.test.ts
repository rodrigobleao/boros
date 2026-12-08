import { tmpdir } from "node:os";
import { join } from "node:path";
import { CardMigration } from "@boros/shared";
import { describe, expect, it } from "vitest";
import type { Heart } from "../heart";
import { createApp } from "./app";

describe("GET /api/migrations", () => {
  it("lists the card storage migrations under way, with their failures", async () => {
    const migration: CardMigration = {
      project: "app",
      total: 30,
      done: 29,
      failures: [{ card: "APP-5", error: "Could not add the blocking issue" }],
      retryAt: "2026-12-08T10:01:00.000Z",
    };
    const { app } = createApp({
      heart: { cardMigrations: () => [migration] } as unknown as Heart,
      settings: { get: () => ({}) } as never,
      passkeys: {} as never,
      uiDist: join(tmpdir(), "no-ui"),
      settingsRepo: tmpdir(),
      authDisabled: true,
    });

    const body: unknown = await (await app.request("/api/migrations")).json();

    expect(CardMigration.array().parse(body)).toEqual([migration]);
  });
});

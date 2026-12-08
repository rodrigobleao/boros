import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import type { Heart } from "../heart";
import { createApp } from "./app";

function ui() {
  const dist = tempDir("ui-dist");
  mkdirSync(join(dist, "assets"));
  writeFileSync(join(dist, "index.html"), "<!doctype html>");
  writeFileSync(join(dist, "assets/index-abc123.js"), "export {};");
  const { app } = createApp({
    heart: {} as unknown as Heart,
    settings: {} as never,
    passkeys: {} as never,
    uiDist: dist,
    settingsRepo: dist,
    authDisabled: true,
  });
  const cacheControl = async (path: string) => (await app.request(path)).headers.get("cache-control");
  return { cacheControl };
}

describe("serving the UI", () => {
  it("lets the browser keep the build's hashed assets", async () => {
    expect(await ui().cacheControl("/assets/index-abc123.js")).toBe("public, max-age=31536000, immutable");
  });

  it("never lets the browser keep the page answered for a missing asset", async () => {
    expect(await ui().cacheControl("/assets/index-gone.js")).toBeNull();
  });

  it("leaves the page itself to be asked again", async () => {
    expect(await ui().cacheControl("/")).toBeNull();
  });
});

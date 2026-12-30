import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Shift } from "@boros/application";
import { RecordedTroubles, testApplication, until } from "@boros/application/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { serve } from "../serve.ts";

const handed = vi.hoisted((): { shift: Shift | undefined } => ({ shift: undefined }));
vi.mock("@boros/application", async (actual) => ({
  ...(await actual<object>()),
  workUntilTold: (_app: unknown, shift: Shift) => {
    handed.shift = shift;
    return new Promise(() => {});
  },
}));
vi.mock("@boros/jobs", async (actual) => ({
  ...(await actual<object>()),
  ownStart: () => "Tue Dec 29 05:42:53 2026",
}));

let dataDir: string;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "boros-first-pass-handed-"));
});
afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

describe("the work that boros serve starts", () => {
  it("writes, at its first pass that ends well, the process as the lock of the data folder names it", async () => {
    const troubles = new RecordedTroubles();
    void serve(testApplication({ troubles }), dataDir, { tokens: [] }, "127.0.0.1:0");
    await until(() => handed.shift !== undefined);
    const file = join(dataDir, "first-pass.json");

    handed.shift?.passes?.began();
    handed.shift?.passes?.ended("failed");
    expect(existsSync(file)).toBe(false);
    handed.shift?.passes?.began();
    handed.shift?.passes?.ended("well");

    const written = readFileSync(file, "utf8");
    expect(written).toBe(`{"pid":${process.pid},"startedAt":"Tue Dec 29 05:42:53 2026"}`);
    expect(written).toBe(readFileSync(join(dataDir, "run.lock"), "utf8"));
    expect(troubles.told).toEqual([
      { about: "the file of the first pass of the work", wrong: [] },
      { about: "the file of the last pass that ended well", wrong: [] },
    ]);
  });
});

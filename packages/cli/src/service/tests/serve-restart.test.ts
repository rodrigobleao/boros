import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { oneStep, plan, stream, testApplication } from "@boros/application/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLOCK } from "../../commands/compose.ts";
import { EXIT_TO_RUN_TAKEN_UPDATE, LOCK_FILE } from "../../constants.ts";
import { waitOnTheClockUntil } from "../../testing/clock-wait.ts";
import type { TakenUpdate } from "../../updates/self-updates.ts";
import { serve, USUAL_PACES } from "../serve.ts";

const WHY = "boros: took a new version";
const [READING_EVERY_MS, DAILY_READING_LOOK_EVERY_MS, WATCHING_EVERY_MS, WATCHING] = USUAL_PACES;

vi.mock("../../updates/self-updates.ts", async (actual) => ({
  ...(await actual<object>()),
  takeReadyCopyOrElse: (_following: unknown, restart: (taken: TakenUpdate) => Promise<undefined>) =>
    restart({ whyBorosEnds: WHY }),
}));

let dataDir: string;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "boros-serve-restart-"));
});
afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

describe("a boros that serves", () => {
  it("ends when it takes a new version, once its work ended and the lock is free", async () => {
    const app = testApplication({ clock: CLOCK });
    await plan(app, stream, oneStep);
    const ended: unknown[] = [];
    const ending = {
      say: (line: string) => ended.push(line),
      end: (code: number) => ended.push({ code, isLockHeld: existsSync(join(dataDir, LOCK_FILE)) }),
    };
    const open = await serve(
      app,
      dataDir,
      { tokens: [] },
      "127.0.0.1:0",
      READING_EVERY_MS,
      DAILY_READING_LOOK_EVERY_MS,
      WATCHING_EVERY_MS,
      { ...WATCHING, ending },
    );
    await waitOnTheClockUntil(() => ended.length === 2);

    expect(ended).toEqual([WHY, { code: EXIT_TO_RUN_TAKEN_UPDATE, isLockHeld: false }]);
    expect(open.passes().underWay).toBeUndefined();
    expect(app.world.log).toContain(`merge ${stream}`);
  });
});

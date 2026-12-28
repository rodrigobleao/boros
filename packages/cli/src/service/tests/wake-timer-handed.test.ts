import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Shift } from "@boros/application";
import { testApplication } from "@boros/application/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { work } from "../../commands/commands.ts";
import { serve } from "../serve.ts";

const WORK_IS_OVER = "The work of this test is over.";
const handed = vi.hoisted((): { shifts: Shift[] } => ({ shifts: [] }));
vi.mock("@boros/application", async (actual) => ({
  ...(await actual<object>()),
  workUntilTold: async (_app: unknown, shift: Shift) => {
    handed.shifts.push(shift);
    throw new Error(WORK_IS_OVER);
  },
}));
vi.mock("../../installation/instance-lock.ts", () => ({
  acquireInstanceLock: () => Promise.resolve({ release: () => undefined }),
}));

let dataDir: string;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "boros-wake-timer-"));
  handed.shifts.length = 0;
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(dataDir, { recursive: true, force: true });
});

describe("the timer of the next wake that an entry point hands to its work", () => {
  it.each([
    ["boros run", () => work(testApplication({}), dataDir)],
    ["boros run --wait", () => work(testApplication({}), dataDir, true)],
    ["boros serve", () => serve(testApplication({}), dataDir, { tokens: [] }, "127.0.0.1:0")],
  ])("ends at the time asked for, and is let go when it is cleared, for %s", async (_entryPoint, start) => {
    await expect(start()).rejects.toThrow(WORK_IS_OVER);
    const startWakeTimer = handed.shifts[0]?.startWakeTimer;
    const running = vi.getTimerCount();
    let ended = 0;
    void startWakeTimer?.(500).ended.then(() => {
      ended += 1;
    });
    await vi.advanceTimersByTimeAsync(499);
    expect(ended).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(ended).toBe(1);

    startWakeTimer?.(500).clear();
    expect(vi.getTimerCount()).toBe(running);
  });
});

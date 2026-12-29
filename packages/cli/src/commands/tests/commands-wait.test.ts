import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testApplication } from "@boros/application/testing";
import { MAX_TIMER_DELAY_MS, MS_PER_DAY } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { waitOnTheClockUntil } from "../../testing/clock-wait.ts";
import { work, workUntilToldToStop } from "../commands.ts";

const answersOfWaits = vi.hoisted((): unknown[] => []);
// The policy bounds every hold and revisit to a day, so the loop is told of a far wake directly.
vi.mock("@boros/application", async (actual) => ({
  ...(await actual<object>()),
  workUntilTold: async (_app: unknown, shift: { wait: (ms: number | undefined) => Promise<unknown> }) => {
    answersOfWaits.push(await shift.wait(30 * MS_PER_DAY));
  },
}));
// The lock reads the table of processes, which a sandbox may forbid; this test is about the timer.
vi.mock("../../installation/instance-lock.ts", () => ({
  acquireInstanceLock: () => Promise.resolve({ release: () => undefined }),
}));

let dataDir: string;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "boros-commands-wait-"));
  answersOfWaits.length = 0;
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dataDir, { recursive: true, force: true });
});

describe("working from the command line when it is told to wait", () => {
  it("hands the timer no more than the cap for a wait past the limit of Node, and then works again", async () => {
    const setTimer = vi.spyOn(globalThis, "setTimeout");
    const working = work(testApplication({}), dataDir, true);
    const longWaits = () => setTimer.mock.calls.filter(([, ms]) => ms === MAX_TIMER_DELAY_MS);
    await waitOnTheClockUntil(() => longWaits().length > 0);
    expect(answersOfWaits).toEqual([]);
    longWaits()[0]?.[0]();
    await working;
    expect(longWaits()).toHaveLength(1);
    expect(answersOfWaits).toEqual([true]);
  });

  it("waits no more, and does not work again, once it is told to stop", async () => {
    const told = Promise.withResolvers<void>();
    const working = workUntilToldToStop(testApplication({}), dataDir, true, told.promise);
    told.resolve();
    await working;
    expect(answersOfWaits).toEqual([false]);
  });
});

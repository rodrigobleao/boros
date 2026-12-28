import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testApplication } from "@boros/application/testing";
import { MAX_TIMER_DELAY_MS, MS_PER_DAY } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { work } from "../commands.ts";

/** The delays that the work handed the timer, and what each wait answered. */
const seen = vi.hoisted((): { slept: number[]; answers: unknown[] } => ({ slept: [], answers: [] }));
vi.mock("node:timers/promises", () => ({
  setTimeout: (ms: number, value: unknown) => {
    seen.slept.push(ms);
    return Promise.resolve(value);
  },
}));
// The policy bounds every hold and revisit to a day, so the loop is told of a far wake directly.
vi.mock("@boros/application", async (actual) => ({
  ...(await actual<object>()),
  workUntilTold: async (_app: unknown, shift: { wait: (ms: number | undefined) => Promise<unknown> }) => {
    seen.answers.push(await shift.wait(30 * MS_PER_DAY));
  },
}));
// The lock reads the table of processes, which a sandbox may forbid; this test is about the timer.
vi.mock("../../installation/instance-lock.ts", () => ({
  acquireInstanceLock: () => Promise.resolve({ release: () => undefined }),
}));

let dataDir: string;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "boros-commands-wait-"));
  seen.slept.length = 0;
  seen.answers.length = 0;
});
afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

describe("working from the command line when it is told to wait", () => {
  it("hands the timer no more than the cap for a wait past the limit of Node, and then works again", async () => {
    await work(testApplication({}), dataDir, true);
    expect(seen.slept).toEqual([MAX_TIMER_DELAY_MS]);
    expect(seen.answers).toEqual([true]);
  });
});

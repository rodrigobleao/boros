import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SPAWNED_FILE } from "../constants.ts";
import { inspectJob } from "../where-job-is.ts";

const SPAWNED_AT_MS = Date.UTC(2026, 0, 1);

const root = mkdtempSync(join(tmpdir(), "boros-start-of-job-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("a job that was spawned and has not named itself", () => {
  it.each([
    { afterMs: 59_999, state: "starting" },
    { afterMs: 60_000, state: "lost" },
  ])("is $state $afterMs milliseconds later, since a loaded machine starts a program late", async (told) => {
    const spawned = join(root, SPAWNED_FILE);
    writeFileSync(spawned, '"a-start"');
    utimesSync(spawned, new Date(SPAWNED_AT_MS), new Date(SPAWNED_AT_MS));
    vi.setSystemTime(SPAWNED_AT_MS + told.afterMs);
    expect(await inspectJob(root)).toEqual({ state: told.state });
  });
});

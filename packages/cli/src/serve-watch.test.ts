import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { WorkStore } from "@boros/application";
import { handClock, MemoryStore, TEST_POLICY, testApplication } from "@boros/application/testing";
import { MS_PER_MINUTE } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EXIT_FAILED } from "./constants.ts";
import { PROPOSING_EVERY_MS } from "./proposals.ts";
import { READING_EVERY_MS } from "./readings.ts";
import { type Serving, serve } from "./serve.ts";
import type { Ending, PassRecord } from "./watch.ts";

const POLL_MS = 10;
const POLLS = 500;
const LOOK_EVERY_MS = 1_000;

let dataDir: string;
let serving: Serving | undefined;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "boros-serve-watch-"));
  // Only the timer of the watch is the test's: the API and the readings keep the clock of the machine.
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
});
afterEach(async () => {
  vi.useRealTimers();
  await serving?.close();
  serving = undefined;
  rmSync(dataDir, { recursive: true, force: true });
});

/** Waits until what is known of the passes holds, however slow the machine is. */
async function until(open: Serving, holds: (passes: PassRecord) => boolean): Promise<void> {
  for (let poll = 0; poll < POLLS && !holds(open.passes()); poll++) await sleep(POLL_MS);
  expect(holds(open.passes())).toBe(true);
}

/** A store that answers the transaction of the start of boros, before its door opens, and never another. */
function stuckAfterTheStart() {
  const memory = new MemoryStore();
  const stuck = Promise.withResolvers<void>();
  let asked = 0;
  const store: WorkStore = {
    close: () => memory.close(),
    transaction: (work) => {
      asked += 1;
      if (asked === 1) return memory.transaction(work);
      stuck.resolve();
      return new Promise(() => {});
    },
  };
  return { store, stuck: stuck.promise };
}

/** A boros that serves on a hand clock, with a limit of one minute, whose ending is only written down. */
async function serving1Minute(store?: WorkStore) {
  const clock = handClock();
  const lines: string[] = [];
  const codes: number[] = [];
  const ending: Ending = { say: (line) => lines.push(line), end: (code) => codes.push(code) };
  const app = testApplication({
    clock,
    policy: { ...TEST_POLICY, longestPassMinutes: 1 },
    ...(store && { store }),
  });
  const watching = { everyMs: LOOK_EVERY_MS, ending };
  const open = await serve(
    app,
    dataDir,
    { tokens: [] },
    "127.0.0.1:0",
    READING_EVERY_MS,
    PROPOSING_EVERY_MS,
    watching,
  );
  serving = open;
  return { clock, lines, codes, open };
}

describe("a boros that serves, watching its work", () => {
  it("ends itself when a pass of its work never ends, and says which", async () => {
    const { store, stuck } = stuckAfterTheStart();
    const { clock, lines, codes, open } = await serving1Minute(store);
    await stuck;
    await until(open, (passes) => passes.underWay !== undefined);

    expect(open.passes().underWay).toEqual({ pass: 1, since: 1_000 });
    clock.advance(MS_PER_MINUTE);
    vi.advanceTimersByTime(LOOK_EVERY_MS);
    expect(codes).toEqual([]);
    clock.advance(1);
    vi.advanceTimersByTime(LOOK_EVERY_MS);

    expect(codes).toEqual([EXIT_FAILED]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("pass 1 has been under way since 1970-01-01T00:00:01.000Z");
  });

  it("watches no more once it is closed", async () => {
    const { store, stuck } = stuckAfterTheStart();
    const { clock, codes, open } = await serving1Minute(store);
    await stuck;
    await until(open, (passes) => passes.underWay !== undefined);

    await open.close();
    serving = undefined;
    clock.advance(60 * MS_PER_MINUTE);
    vi.advanceTimersByTime(LOOK_EVERY_MS);

    expect(codes).toEqual([]);
  });

  it("tells when the last pass of its work ended, and when the work last had nothing to do", async () => {
    const { clock, codes, open } = await serving1Minute();
    await until(open, (passes) => passes.lastIdleAt !== undefined);

    expect(open.passes()).toEqual({ underWay: undefined, lastEndedAt: clock.now(), lastIdleAt: clock.now() });
    // Waiting with nothing to do is no pass, however long it lasts.
    clock.advance(60 * MS_PER_MINUTE);
    vi.advanceTimersByTime(LOOK_EVERY_MS);
    expect(codes).toEqual([]);
  });
});

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { UnderWay, WorkStore } from "@boros/application";
import {
  handClock,
  MemoryStore,
  oneStep,
  plan,
  stream,
  TEST_POLICY,
  testApplication,
} from "@boros/application/testing";
import { MS_PER_MINUTE } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EXIT_FAILED } from "../../constants.ts";
import { READING_EVERY_MS } from "../../shared/readings.ts";
import { waitOnTheClockUntil } from "../../testing/clock-wait.ts";
import { DAILY_READING_LOOK_EVERY_MS } from "../daily-readings.ts";
import { WATCHING_EVERY_MS } from "../log-watch.ts";
import { type Serving, serve } from "../serve.ts";
import type { Ending } from "../watch.ts";

const LOOK_EVERY_MS = 1_000;
const TRANSACTIONS_BEFORE_THE_DOOR_OPENS = 4;

let dataDir: string;
let serving: Serving | undefined;
let letPassEnd = () => {};
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "boros-serve-watch-"));
  // Only the timer of the watch is the test's: the API and the readings keep the clock of the machine.
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
});
afterEach(async () => {
  vi.useRealTimers();
  letPassEnd();
  letPassEnd = () => {};
  await serving?.close();
  serving = undefined;
  rmSync(dataDir, { recursive: true, force: true });
});

/**
 * What is under way, as the start of boros is told, and never again: the first pass is stuck in its
 * idle moment, which asks next. Nothing else that boros does as it serves asks it, so closing ends.
 */
function stuckInTheFirstPass() {
  const stuck = Promise.withResolvers<void>();
  const letGo = Promise.withResolvers<[]>();
  letPassEnd = () => letGo.resolve([]);
  let asked = 0;
  const underWay: UnderWay = {
    list: async () => {
      asked += 1;
      if (asked === 1) return [];
      stuck.resolve();
      return letGo.promise;
    },
    stop: async () => {},
    listRunsUnderWayOfStream: async () => [],
    endForNow: async () => {},
    wasEndedForNow: async () => false,
    endProcessesLeftByEndedWork: async () => [],
    processesEndedAfterWork: async () => [],
  };
  return { underWay, stuck: stuck.promise };
}

function storeStuckOnceTheDoorOpened() {
  const memory = new MemoryStore();
  const stuck = Promise.withResolvers<void>();
  const letGo = Promise.withResolvers<void>();
  let asked = 0;
  const store: WorkStore = {
    close: () => memory.close(),
    transaction: async (work) => {
      asked += 1;
      if (asked > TRANSACTIONS_BEFORE_THE_DOOR_OPENS) {
        stuck.resolve();
        await letGo.promise;
      }
      return memory.transaction(work);
    },
  };
  return { store, stuck: stuck.promise, letGo: () => letGo.resolve() };
}

/** A boros that serves on a hand clock, with a limit of one minute, whose ending is only written down. */
async function serving1Minute(ports: { store?: WorkStore; underWay?: UnderWay } = {}) {
  const clock = handClock();
  const lines: string[] = [];
  const codes: number[] = [];
  const ending: Ending = { say: (line) => lines.push(line), end: (code) => codes.push(code) };
  const { store, underWay } = ports;
  const policy = { ...TEST_POLICY, longestPassMinutes: 1 };
  const made = testApplication({ clock, policy, ...(store && { store }) });
  const app = underWay ? { ...made, underWay } : made;
  const watching = { everyMs: LOOK_EVERY_MS, ending };
  const open = await serve(
    app,
    dataDir,
    { tokens: [] },
    "127.0.0.1:0",
    READING_EVERY_MS,
    DAILY_READING_LOOK_EVERY_MS,
    WATCHING_EVERY_MS,
    watching,
  );
  serving = open;
  return { clock, lines, codes, open, app };
}

describe("a boros that serves, watching its work", () => {
  it("ends itself when a pass of its work never ends, and says which", async () => {
    const { underWay, stuck } = stuckInTheFirstPass();
    const { clock, lines, codes, open } = await serving1Minute({ underWay });
    await stuck;
    await waitOnTheClockUntil(() => open.passes().underWay !== undefined);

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
    const { underWay, stuck } = stuckInTheFirstPass();
    const { clock, codes, open } = await serving1Minute({ underWay });
    await stuck;
    await waitOnTheClockUntil(() => open.passes().underWay !== undefined);

    const closing = open.close();
    letPassEnd();
    await closing;
    serving = undefined;

    expect(open.passes().underWay).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
    clock.advance(60 * MS_PER_MINUTE);
    vi.advanceTimersByTime(LOOK_EVERY_MS);
    expect(codes).toEqual([]);
  });

  it("goes on watching while it closes, so that a boros stuck as it closes ends itself too", async () => {
    const { store, stuck, letGo } = storeStuckOnceTheDoorOpened();
    const { clock, codes, open } = await serving1Minute({ store });
    await stuck;
    await waitOnTheClockUntil(() => open.passes().underWay !== undefined);

    const closing = open.close();
    clock.advance(MS_PER_MINUTE + 1);
    vi.advanceTimersByTime(LOOK_EVERY_MS);
    // Let go before anything is expected: what closes the boros after the test waits for the store too.
    letGo();
    await closing;
    serving = undefined;

    expect(codes).toEqual([EXIT_FAILED]);
  });

  it("goes on watching a commit that is stuck as boros closes, though no pass waited for it before", async () => {
    const { clock, codes, open, app } = await serving1Minute();
    const committing = Promise.withResolvers<void>();
    const letGo = Promise.withResolvers<void>();
    const seal = app.world.seal.bind(app.world);
    app.world.seal = async (...asked) => {
      committing.resolve();
      await letGo.promise;
      return seal(...asked);
    };
    letPassEnd = letGo.resolve;
    await plan(app, stream, oneStep);
    await committing.promise;
    await waitOnTheClockUntil(() => open.passes().underWay === undefined);

    const closing = open.close();
    await waitOnTheClockUntil(() => open.passes().underWay !== undefined);
    clock.advance(MS_PER_MINUTE + 1);
    vi.advanceTimersByTime(LOOK_EVERY_MS);
    letGo.resolve();
    await closing;
    serving = undefined;

    expect(codes).toEqual([EXIT_FAILED]);
  });

  it("tells when the last pass of its work ended, and when the work last had nothing to do", async () => {
    const { clock, codes, open } = await serving1Minute();
    await waitOnTheClockUntil(() => open.passes().lastIdleAt !== undefined);

    expect(open.passes()).toEqual({ underWay: undefined, lastEndedAt: clock.now(), lastIdleAt: clock.now() });
    // Waiting with nothing to do is no pass, however long it lasts.
    clock.advance(60 * MS_PER_MINUTE);
    vi.advanceTimersByTime(LOOK_EVERY_MS);
    expect(codes).toEqual([]);
  });
});

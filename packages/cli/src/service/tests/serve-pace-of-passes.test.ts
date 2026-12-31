import { mkdtempSync, rmSync } from "node:fs";
import { Server as HttpServer } from "node:http";
import { Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type FakeEnding,
  FakeInbox,
  oneStep,
  plan,
  stream,
  TEST_POLICY,
  TEST_PROJECT,
  type TestApplication,
  testApplication,
  waitingRequest,
} from "@boros/application/testing";
import { PolicySchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLOCK } from "../../commands/compose.ts";
import { READING_EVERY_MS } from "../../shared/readings.ts";
import { readWhenLastPassEndedWell } from "../last-good-pass.ts";
import { type Serving, serve } from "../serve.ts";
import { Wakes } from "../wakes.ts";

vi.mock("@boros/jobs", async (actual) => ({
  ...(await actual<object>()),
  ownStart: () => "Tue Dec 29 05:42:53 2026",
}));

const START_MS = Date.UTC(2026, 11, 30, 9);
const LIMIT_MS = 8 * 60_000;
const PACE_MS = 2 * 60_000;

let dataDir: string;
let serving: Serving | undefined;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "boros-pace-of-passes-"));
  vi.useFakeTimers({ now: START_MS });
  vi.spyOn(Server.prototype, "address").mockReturnValue({ address: "127.0.0.1", family: "IPv4", port: 9 });
  vi.spyOn(Server.prototype, "listen").mockImplementation(function (this: Server, ...given: unknown[]) {
    const onListening = given.at(-1);
    if (typeof onListening === "function") onListening();
    return this;
  });
});
afterEach(async () => {
  await serving?.close();
  serving = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
  rmSync(dataDir, { recursive: true, force: true });
});

async function serveUnderLimit(prepare: (app: TestApplication) => Promise<unknown> = async () => {}) {
  const policy = PolicySchema.parse({ ...TEST_POLICY, health: { passMinutes: LIMIT_MS / 60_000 } });
  const app = testApplication({ clock: CLOCK, policy });
  await prepare(app);
  const open = await serve(app, dataDir, { tokens: [] }, "127.0.0.1:0");
  serving = open;
  await vi.advanceTimersByTimeAsync(0);
  return { app, open };
}
const lastGoodPassAfterStart = () => {
  const read = readWhenLastPassEndedWell(dataDir);
  return read.kind === "ended" ? read.endedWellAt - START_MS : read;
};

describe("the passes of a boros that serves, when nothing is asked and nothing is due", () => {
  it("come four times within the limit of the policy, and each is kept for another process to read", async () => {
    await serveUnderLimit();
    expect(lastGoodPassAfterStart()).toBe(0);

    await vi.advanceTimersByTimeAsync(PACE_MS - 1);
    expect(lastGoodPassAfterStart()).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(lastGoodPassAfterStart()).toBe(PACE_MS);
    await vi.advanceTimersByTimeAsync(LIMIT_MS - PACE_MS);
    expect(lastGoodPassAfterStart()).toBe(LIMIT_MS);
  });

  it("go on at that pace while a run is under way, and start no other run", async () => {
    const running = Promise.withResolvers<FakeEnding>();
    let runs = 0;
    await serveUnderLimit(async (app) => {
      app.world.onRun = () => {
        runs += 1;
        return running.promise;
      };
      await plan(app, stream, oneStep);
    });
    expect(runs).toBe(1);

    await vi.advanceTimersByTimeAsync(LIMIT_MS);
    expect(lastGoodPassAfterStart()).toBe(LIMIT_MS);
    expect(runs).toBe(1);
    running.resolve({ kind: "succeeded", summary: "done" });
  });

  it("come no more once boros closes: nothing wakes the work again, and the file stays as it was", async () => {
    const { open } = await serveUnderLimit();
    const wake = vi.spyOn(Wakes.prototype, "wake");
    await vi.advanceTimersByTimeAsync(PACE_MS);
    expect(wake).toHaveBeenCalledTimes(1);

    const closing = open.close();
    await vi.advanceTimersByTimeAsync(LIMIT_MS);
    await closing;
    serving = undefined;

    expect(wake).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    expect(lastGoodPassAfterStart()).toBe(PACE_MS);
  });
});

describe("a boros that serves, by a clock that the test moves", () => {
  it("works at once on what a reading took in, before anything else wakes it", async () => {
    const inbox = new FakeInbox();
    const app = testApplication({ clock: CLOCK, inbox });
    serving = await serve(
      app,
      dataDir,
      { tokens: [] },
      "127.0.0.1:0",
      READING_EVERY_MS,
      undefined,
      10 * READING_EVERY_MS,
    );
    await vi.advanceTimersByTimeAsync(0);
    inbox.ask(TEST_PROJECT, waitingRequest(1, "Sell maps"));

    await vi.advanceTimersByTimeAsync(READING_EVERY_MS - 1);
    expect(app.world.requests).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(app.world.requests).not.toEqual([]);
  });

  it("is closed only once its server let go of every connection", async () => {
    vi.spyOn(HttpServer.prototype, "close").mockImplementation(function (this: HttpServer, onClosed) {
      setTimeout(() => onClosed?.(), PACE_MS);
      return this;
    });
    const { open } = await serveUnderLimit();
    let isClosed = false;
    const closing = open.close().then(() => {
      isClosed = true;
    });
    serving = undefined;

    await vi.advanceTimersByTimeAsync(PACE_MS - 1);
    expect(isClosed).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await closing;
    expect(isClosed).toBe(true);
  });
});

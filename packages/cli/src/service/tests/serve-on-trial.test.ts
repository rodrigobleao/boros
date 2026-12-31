import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { mintToken } from "@boros/api";
import type { UnderWay } from "@boros/application";
import {
  handClock,
  historyOf,
  oneStep,
  statusOf,
  stream,
  TEST_POLICY,
  TEST_PROJECT,
  type TestApplication,
} from "@boros/application/testing";
import { MS_PER_MINUTE, StreamIdSchema } from "@boros/kernel";
import { SCHEMA_VERSION } from "@boros/store-sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DailyBackups } from "../../backups/daily-backups.ts";
import { VERSION } from "../../constants.ts";
import { Readings } from "../../shared/readings.ts";
import { type ApiWithoutPort, openApisWithoutPort } from "../../testing/api-without-port.ts";
import { waitOnTheClockUntil } from "../../testing/clock-wait.ts";
import { type HeldBench, ON_TRIAL, openHeldBench, WAITING_STREAM } from "../../testing/held-bench.ts";
import { RUNTIME_OF_THIS_BOROS, SelfUpdates } from "../../updates/self-updates.ts";
import { DailyReadings } from "../daily-readings.ts";
import { IssueReadings } from "../issue-readings.ts";
import { type Serving, serve } from "../serve.ts";
import { Watch } from "../watch.ts";

vi.mock("@boros/jobs", async (actual) => ({
  ...(await actual<object>()),
  ownStart: () => "Tue Dec 29 05:42:53 2026",
}));

const NEW_STREAM = StreamIdSchema.parse("asked-during-the-trial");
const ORDER = { intent: "Let readers search by author.", stream: NEW_STREAM, steps: oneStep };
const REQUESTS = `/v1/projects/${TEST_PROJECT.id}/requests`;
const STREAMS = `/v1/projects/${TEST_PROJECT.id}/streams`;
const HOLD_BEGINS =
  "boros: commit bbbbbbbbbb is on trial and changed the tables of the database: until it proved itself it answers readings, takes no order and starts no work";
const HOLD_ENDS = "boros: the trial of commit bbbbbbbbbb is closed: it takes orders and works from now on";
const LOOK_EVERY_MS = 10;

const ana = mintToken("ana");

let bench: HeldBench;
let api: ApiWithoutPort;
let serving: Serving | undefined;
let lines: string[];
let codes: number[];
beforeEach(() => {
  bench = openHeldBench();
  api = openApisWithoutPort();
  lines = [];
  codes = [];
});
afterEach(async () => {
  await serving?.close();
  serving = undefined;
  vi.restoreAllMocks();
  bench.remove();
});

function spyOnWorkBeside() {
  const spies = [
    vi.spyOn(Readings.prototype, "every"),
    vi.spyOn(DailyReadings.prototype, "lookEvery"),
    vi.spyOn(IssueReadings.prototype, "lookEvery"),
    vi.spyOn(DailyBackups.prototype, "every"),
    vi.spyOn(SelfUpdates.prototype, "every").mockReturnValue({ stop: async () => {} }),
    vi.spyOn(Watch.prototype, "start"),
  ];
  return () => spies.map(({ mock }) => mock.calls.length);
}

async function serveVersion(app: TestApplication): Promise<Serving> {
  const ending = { say: (line: string) => lines.push(line), end: (code: number) => codes.push(code) };
  const followed = {
    project: TEST_PROJECT,
    doctorFlags: [],
    rehearsalFlags: [],
    runtime: RUNTIME_OF_THIS_BOROS,
    everyMs: MS_PER_MINUTE,
  };
  const open = await serve(
    app,
    bench.dataDir,
    { tokens: [ana.entry] },
    "127.0.0.1:0",
    undefined,
    undefined,
    undefined,
    { everyMs: LOOK_EVERY_MS, ending },
    undefined,
    undefined,
    followed,
  );
  serving = open;
  return open;
}

async function closeServing(): Promise<void> {
  await serving?.close();
  serving = undefined;
}

const order = () => api.ask("POST", REQUESTS, ana.token, ORDER);

async function readWhatWorkLeaves(app: TestApplication) {
  return {
    pending: await app.store.transaction((tx) => tx.pendingEffects()),
    streams: await app.store.transaction((tx) => tx.streams()),
    histories: [await historyOf(app, stream), await historyOf(app, WAITING_STREAM)],
    log: [...app.world.log],
    runs: app.world.requests.length,
    underWay: await app.world.list(),
  };
}

const isMerged = async (app: TestApplication, name: typeof stream) =>
  (await statusOf(app, name)).status === "merged";

describe("a version on trial that changed the tables of the store", () => {
  it("leaves the effect that waits, the run under way and a request alone, and takes them up once its trial closes", async () => {
    const older = await bench.leaveWorkOfOlderBoros();
    bench.openTrial();
    const app = bench.openVersionOnTrial(older);
    const readWorkBeside = spyOnWorkBeside();
    const listUnderWay = vi.spyOn(app.world, "list");
    const before = await readWhatWorkLeaves(app);
    expect(before.pending.map((pending) => pending.stream)).toEqual([stream, WAITING_STREAM]);
    expect([before.runs, before.underWay.length]).toEqual([1, 1]);
    listUnderWay.mockClear();

    const open = await serveVersion(app);
    await waitOnTheClockUntil(() => bench.firstPass() !== undefined);

    expect(bench.firstPass()).toBe(`{"pid":${process.pid},"startedAt":"Tue Dec 29 05:42:53 2026"}`);
    const refused = await order();
    expect([refused.status, refused.headers["retry-after"]]).toEqual([503, "120"]);
    expect(JSON.parse(refused.body)).toMatchObject({ type: "urn:boros:problem:version-on-trial" });
    expect((await api.ask("GET", STREAMS, ana.token)).status).toBe(200);
    expect((await api.ask("GET", "/healthz")).body).toBe('{"status":"up"}');
    expect(readWorkBeside()).toEqual([0, 0, 0, 0, 0, 0]);
    expect(listUnderWay).not.toHaveBeenCalled();
    expect(open.passes()).toEqual({ underWay: undefined, lastEndedAt: undefined, lastIdleAt: undefined });
    expect(readdirSync(bench.dataDir).filter((name) => /last-good-pass|backups/.test(name))).toEqual([]);
    expect(await readWhatWorkLeaves(app)).toEqual(before);
    expect(await app.store.transaction((tx) => tx.installationRecords())).toEqual([
      { kind: "started", version: VERSION, commit: ON_TRIAL, at: expect.any(Number) },
    ]);
    expect(lines).toEqual([HOLD_BEGINS]);

    bench.run.resolve({ kind: "succeeded", summary: "done" });
    bench.closeTrial();
    await waitOnTheClockUntil(async () => (await order()).status === 202);
    await waitOnTheClockUntil(
      async () =>
        (await isMerged(app, stream)) &&
        (await isMerged(app, WAITING_STREAM)) &&
        (await isMerged(app, NEW_STREAM)),
    );

    expect(lines).toEqual([HOLD_BEGINS, HOLD_ENDS]);
    expect(readWorkBeside()).toEqual([1, 1, 1, 1, 1, 1]);
    expect(app.world.requests.map(({ workspace }) => workspace.stream)).toEqual([
      stream,
      WAITING_STREAM,
      NEW_STREAM,
    ]);
    expect(await app.store.transaction((tx) => tx.installationRecords())).toHaveLength(1);
    expect(codes).toEqual([]);
  });

  it("is held again when it is started again, though the tables are new already", async () => {
    const older = await bench.leaveWorkOfOlderBoros();
    bench.openTrial();
    await serveVersion(bench.openVersionOnTrial(older));
    await closeServing();
    expect(existsSync(join(bench.dataDir, `boros.db.before-version-${SCHEMA_VERSION}`))).toBe(true);

    const again = bench.openVersionOnTrial(older);
    const before = await readWhatWorkLeaves(again);
    await serveVersion(again);

    expect((await order()).status).toBe(503);
    expect(await readWhatWorkLeaves(again)).toEqual(before);
    expect(lines).toEqual([HOLD_BEGINS, HOLD_BEGINS]);
  });

  it("closes when it is told to, frees the lock and says no more", async () => {
    bench.openTrial();
    const app = bench.openVersionOnTrial();
    const readWorkBeside = spyOnWorkBeside();
    await serveVersion(app);
    expect(existsSync(join(bench.dataDir, "run.lock"))).toBe(true);

    await closeServing();

    expect(existsSync(join(bench.dataDir, "run.lock"))).toBe(false);
    expect(lines).toEqual([HOLD_BEGINS]);
    expect(readWorkBeside()).toEqual([0, 0, 0, 0, 0, 0]);
    expect(codes).toEqual([]);
  });

  it("is not ended for a pass that lasts too long, however long its trial lasts", async () => {
    bench.openTrial();
    const clock = handClock();
    const look = vi.spyOn(Watch.prototype, "look");
    const policy = { ...TEST_POLICY, longestPassMinutes: 1 };
    const open = await serveVersion({ ...bench.openVersionOnTrial(), clock, policy });
    await waitOnTheClockUntil(() => bench.firstPass() !== undefined);
    clock.advance(10 * MS_PER_MINUTE);
    bench.closeTrial();
    await waitOnTheClockUntil(() => open.passes().lastIdleAt !== undefined && look.mock.calls.length > 1);

    expect(codes).toEqual([]);
    expect(lines).toEqual([HOLD_BEGINS, HOLD_ENDS]);
  });

  it("starts nothing beside its work when it is told to close as that work begins", async () => {
    bench.openTrial();
    const app = bench.openVersionOnTrial();
    const readWorkBeside = spyOnWorkBeside();
    const asked = Promise.withResolvers<void>();
    const answered = Promise.withResolvers<[]>();
    const list: UnderWay["list"] = () => {
      asked.resolve();
      return answered.promise;
    };
    vi.spyOn(app.world, "list").mockImplementation(list);
    await serveVersion(app);
    bench.closeTrial();
    await asked.promise;
    expect((await order()).status).toBe(503);

    const closing = closeServing();
    answered.resolve([]);
    await closing;

    expect(readWorkBeside()).toEqual([0, 0, 0, 0, 0, 0]);
    expect(codes).toEqual([]);
  });

  it("ends for the service to start it again when its work cannot begin once the trial is closed", async () => {
    bench.openTrial();
    const app = bench.openVersionOnTrial();
    vi.spyOn(app.world, "list").mockRejectedValue(new Error("No process can be listed."));
    await serveVersion(app);
    bench.closeTrial();
    await waitOnTheClockUntil(() => codes.length > 0);

    expect(codes).toEqual([1]);
    expect(lines).toEqual([
      HOLD_BEGINS,
      HOLD_ENDS,
      "boros: the work failed once the trial was closed: No process can be listed.; ending so that the service starts boros again",
    ]);
  });
});

describe("a version on trial that changed no table", () => {
  it("takes orders and works at once", async () => {
    bench.openTrial({ tablesOfLeft: SCHEMA_VERSION });
    const app = bench.openVersionOnTrial();
    const open = await serveVersion(app);

    expect((await order()).status).toBe(202);
    await waitOnTheClockUntil(() => isMerged(app, NEW_STREAM));
    expect(open.passes().lastEndedAt).toBeDefined();
    expect(lines).toEqual([]);
  });
});

describe("a boros that cannot read whether it is on trial", () => {
  it("does not start, says why and leaves the lock alone", async () => {
    mkdirSync(join(bench.dataDir, "update-trial.json"));

    await expect(serveVersion(bench.openVersionOnTrial())).rejects.toThrow(
      `Whether this version is on trial cannot be read in the data folder ${bench.dataDir}: EISDIR`,
    );
    expect(existsSync(join(bench.dataDir, "run.lock"))).toBe(false);
  });
});

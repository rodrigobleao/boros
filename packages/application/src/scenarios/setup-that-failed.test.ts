import { MS_PER_MINUTE, NO_USAGE, PolicySchema, type StreamId, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { GateRequest } from "../ports.ts";
import { ProjectConfigSchema } from "../project/project.ts";
import { runUntilIdle } from "../service/run.ts";
import { handClock } from "../testing/clocks.ts";
import { kindsInLogOf } from "../testing/entry-line.ts";
import { TEST_POLICY, TEST_PROJECT, type TestApplication, testApplication } from "../testing/fakes.ts";
import type { FakeGate } from "../testing/gate-rounds.ts";
import { historyOf, oneStep, plan, statusOf, stream, until } from "../testing/requests.ts";
import { BOROS, listStreamsOf, readStopsOf, withBorosBesideOthers } from "../testing/stopped-queues.ts";

const PACE_MS = 10 * MS_PER_MINUTE;
const ONE_PLACE = PolicySchema.parse({ ...TEST_POLICY, maxConcurrentStreams: 1 });
const TWO_PLACES_AND_NO_REVISITS = PolicySchema.parse({
  ...TEST_POLICY,
  maxConcurrentStreams: 2,
  revisit: { times: 0 },
});
const books = StreamIdSchema.parse("books");
const maps = StreamIdSchema.parse("maps");
const games = StreamIdSchema.parse("games");
const pens = StreamIdSchema.parse("pens");

const SHOP_WITH_SETUP = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  setup: [{ name: "install", command: ["install-the-packages"], timeoutMs: 60_000 }],
});

const PASSED: FakeGate = { kind: "passed" };

function printRefusalOfLockfile(checkedInMs: number): string {
  return [
    `✗ Lockfile failed supply-chain policy check (9/213 entries in ${checkedInMs}ms)`,
    "Error: ERR_PNPM_META_FETCH_FAIL",
    "× installing dependencies",
  ].join("\n");
}

const REFUSED_FIRST: FakeGate = { kind: "refused", printed: printRefusalOfLockfile(11) };
const REFUSED_SECOND: FakeGate = { kind: "refused", printed: printRefusalOfLockfile(8) };
const LINES_OF_SECOND = `exit code 1\n${printRefusalOfLockfile(8)}`;

function isSetupBeforeRun({ ref }: GateRequest): boolean {
  return ref.id.endsWith("-setup");
}

function shopWhoseSetupEnds(end: (request: GateRequest) => FakeGate, policy = ONE_PLACE) {
  const clock = handClock();
  const app = testApplication({ clock, policy, project: SHOP_WITH_SETUP });
  app.world.onGate = ({ name }, _seen, request) => (name === "install" ? end(request) : PASSED);
  const passTime = async () => {
    clock.advance(PACE_MS);
    await runUntilIdle(app);
  };
  return { app, clock, passTime };
}

async function planAndWork(app: TestApplication, streams: readonly StreamId[]): Promise<void> {
  for (const id of streams) await plan(app, id, oneStep);
  await runUntilIdle(app);
}

async function listStatuses(app: TestApplication, streams: readonly StreamId[]): Promise<string[]> {
  return Promise.all(streams.map(async (id) => (await statusOf(app, id)).status));
}

describe("a stream whose setup ends in any way but well before its first run", () => {
  it.each<{ how: string; ended: FakeGate; detail: string }>([
    {
      how: "prints why and ends with 1",
      ended: REFUSED_SECOND,
      detail: LINES_OF_SECOND,
    },
    {
      how: "prints nothing and ends with 1",
      ended: { kind: "refused", printed: "" },
      detail: "exit code 1\nIt printed nothing.",
    },
    {
      how: "prints and goes past its time limit",
      ended: { kind: "lasted", printed: "still at the first package" },
      detail: "stopped after 60000 ms\nstill at the first package",
    },
  ])(
    "is parked at once as could_not_run when it $how, with no agent, attempt or money spent",
    async ({ ended, detail }) => {
      const { app } = shopWhoseSetupEnds(() => ended);
      await planAndWork(app, [stream]);

      expect((await historyOf(app, stream)).slice(1).map(({ body }) => body)).toMatchObject([
        { type: "RunStarted", attempt: 1 },
        { type: "SetupCouldNotRun", step: 0, attempt: 1, gate: "install", detail },
        { type: "StreamParked", reason: "could_not_run" },
      ]);
      expect(await statusOf(app, stream)).toMatchObject({
        status: "parked",
        reason: "could_not_run",
        detail: `The setup command install could not run: ${detail}`,
        at: { status: "ready", step: 0, attempt: 1, spentMicroUsd: 0 },
      });
      expect(app.world.requests).toEqual([]);
      expect(app.world.rounds).toHaveLength(1);
      expect(app.world.notices).toMatchObject([{ reason: "could_not_run", sessions: 0, usage: NO_USAGE }]);
      expect(await readStopsOf(app)).toEqual([]);
    },
  );

  it("is taken up by the clock and reaches the trunk when that was one bad moment, with no person and no stop", async () => {
    let isRegistryAway = true;
    const { app, passTime } = shopWhoseSetupEnds(() => (isRegistryAway ? REFUSED_FIRST : PASSED));
    await planAndWork(app, [stream]);
    expect(await listStatuses(app, [stream])).toEqual(["parked"]);

    isRegistryAway = false;
    await passTime();
    expect(await listStatuses(app, [stream])).toEqual(["merged"]);
    expect(app.world.requests).toMatchObject([{ step: 0, attempt: 1 }]);
    expect(await readStopsOf(app)).toEqual([]);
  });
});

describe("two streams in a row whose setup ends with an exit code", () => {
  it("stop the queue once when their outputs differ by a time in milliseconds, start no third stream, and are taken up by a passing rehearsal", async () => {
    let isRegistryAway = true;
    const { app, passTime } = shopWhoseSetupEnds(({ workspace }) => {
      if (!isRegistryAway) return PASSED;
      return workspace.stream === books ? REFUSED_FIRST : REFUSED_SECOND;
    });
    await planAndWork(app, [books, maps, games]);

    const cause = { gate: "install", firstLines: LINES_OF_SECOND };
    expect(await listStatuses(app, [books, maps, games])).toEqual(["parked", "parked", "ready"]);
    expect(await readStopsOf(app)).toMatchObject([{ ...cause, streams: [books, maps] }]);
    expect(await kindsInLogOf(app, games)).toEqual(["StreamPlanned"]);
    expect(app.world.rounds).toHaveLength(2);
    expect(app.world.requests).toEqual([]);

    await passTime();
    expect(await listStatuses(app, [books, maps, games])).toEqual(["parked", "parked", "ready"]);
    expect(app.world.noticesOfQueueStops).toMatchObject([{ kind: "queue_stopped", ...cause }]);

    isRegistryAway = false;
    await passTime();
    expect(await listStatuses(app, [books, maps, games])).toEqual(["merged", "merged", "merged"]);
    expect(await readStopsOf(app)).toMatchObject([{ ended: { resumed: [books, maps] } }]);
    expect(app.world.noticesOfQueueStops).toHaveLength(1);
  });

  it("have boros ask itself for the work once", async () => {
    const { app: shop } = shopWhoseSetupEnds(() => REFUSED_FIRST);
    const app = withBorosBesideOthers(shop, SHOP_WITH_SETUP);
    await planAndWork(app, [books, maps, games]);
    const asked = "improve-install-cannot-run";
    expect(await listStreamsOf(app, BOROS)).toEqual([asked]);
    expect(await readStopsOf(app)).toMatchObject([{ streams: [books, maps], ownStream: asked }]);
  });

  it("do not stop the queue when their exit codes differ", async () => {
    const { app } = shopWhoseSetupEnds(({ workspace }) =>
      workspace.stream === maps ? { ...REFUSED_SECOND, exitCode: 2 } : REFUSED_FIRST,
    );
    await planAndWork(app, [books, maps, games]);
    expect(await listStatuses(app, [books, maps, games])).toEqual(["parked", "parked", "parked"]);
    expect(await readStopsOf(app)).toEqual([]);
  });

  it("do not stop the queue when that was in a round of gates, which is refused as any work is", async () => {
    const { app } = shopWhoseSetupEnds((request) => (isSetupBeforeRun(request) ? PASSED : REFUSED_FIRST));
    await planAndWork(app, [books, maps]);
    for (const id of [books, maps]) {
      const kinds = await kindsInLogOf(app, id);
      expect(kinds).toContain("GatesFailed");
      expect(kinds).not.toContain("GatesCouldNotRun");
      expect(kinds).not.toContain("SetupCouldNotRun");
    }
    expect(await readStopsOf(app)).toEqual([]);
  });
});

describe("a stream whose own work broke its setup", () => {
  function shopWhereBooksBreaksItsSetup() {
    const registry = { isAway: true };
    const shop = shopWhoseSetupEnds(({ workspace }) => {
      const isBroken =
        workspace.stream === books &&
        shop.app.world.requests.some((request) => request.workspace.stream === books);
      if (isBroken) return REFUSED_SECOND;
      return registry.isAway && (workspace.stream === maps || workspace.stream === games)
        ? REFUSED_FIRST
        : PASSED;
    }, TWO_PLACES_AND_NO_REVISITS);
    const { app } = shop;
    const countSetupsOfBooks = () =>
      app.world.rounds.filter((request) => request.ref.stream === books && isSetupBeforeRun(request)).length;
    const statusOfMapsBeforeSetup = new Map([
      [2, "parked"],
      [3, "merged"],
    ]);
    const answerRound = app.world.onGates;
    app.world.onGates = async (request) => {
      if (request.ref.stream === maps) await until(() => countSetupsOfBooks() >= 2);
      const awaited = statusOfMapsBeforeSetup.get(countSetupsOfBooks());
      if (request.ref.stream === books && isSetupBeforeRun(request) && awaited !== undefined)
        await until(async () => (await statusOf(app, maps)).status === awaited);
      return answerRound(request);
    };
    return { ...shop, registry };
  }

  it("stops the queue with another that failed the same way before it, and stops alone once the trunk passed", async () => {
    const { app, passTime, registry } = shopWhereBooksBreaksItsSetup();
    await planAndWork(app, [books, maps]);
    expect(await kindsInLogOf(app, books)).toContain("GatesFailed");
    expect((await kindsInLogOf(app, books)).slice(-2)).toEqual(["SetupCouldNotRun", "StreamParked"]);
    expect(await readStopsOf(app)).toMatchObject([{ gate: "install", streams: [maps, books] }]);

    registry.isAway = false;
    await passTime();
    const theOneStop = [{ streams: [maps, books], ended: { resumed: [books, maps] } }];
    expect(await readStopsOf(app)).toMatchObject(theOneStop);
    expect(await listStatuses(app, [maps, books])).toEqual(["merged", "parked"]);
    expect(await statusOf(app, books)).toMatchObject({ reason: "could_not_run", at: { attempt: 2 } });
    const failures = (await kindsInLogOf(app, books)).filter((kind) => kind === "SetupCouldNotRun");
    expect(failures).toHaveLength(2);

    registry.isAway = true;
    await planAndWork(app, [games]);
    expect(await statusOf(app, games)).toMatchObject({ status: "parked", reason: "could_not_run" });
    await planAndWork(app, [pens]);
    expect(await listStatuses(app, [pens])).toEqual(["merged"]);
    expect(await readStopsOf(app)).toMatchObject(theOneStop);
  });
});

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { giveOrderToDrain, giveOrderToGoOn, giveOrderToPause } from "@boros/application";
import {
  type FakeEnding,
  oneStep,
  plan,
  statusOf,
  TEST_PROJECT,
  type TestApplication,
  testApplication,
  waitForEver,
} from "@boros/application/testing";
import { StreamIdSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WATCHING_EVERY_MS } from "../../service/log-watch.ts";
import { waitOnTheClockUntil } from "../../testing/clock-wait.ts";
import { scopeOf } from "../../testing/hold-back-bench.ts";
import { workUntilToldToStop } from "../commands.ts";
import { CLOCK } from "../compose.ts";

vi.mock("@boros/jobs", async (actual) => ({
  ...(await actual<object>()),
  ownStart: () => "Tue Dec 29 05:42:53 2026",
}));

const ON_SHOP = scopeOf(TEST_PROJECT);
const BOOKS = StreamIdSchema.parse("books");
const MAPS = StreamIdSchema.parse("maps");
const DONE: FakeEnding = { kind: "succeeded", summary: "done" };

let dataDir: string;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "boros-run-under-orders-"));
});
afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

const statusesOf = async (app: TestApplication) => [
  (await statusOf(app, BOOKS)).status,
  (await statusOf(app, MAPS)).status,
];
const isMerged = async (app: TestApplication, stream: typeof BOOKS) =>
  (await statusOf(app, stream)).status === "merged";

async function shopWithTwoStreams(): Promise<TestApplication> {
  const app = testApplication({ clock: CLOCK });
  await plan(app, BOOKS, oneStep);
  await plan(app, MAPS, oneStep);
  return app;
}

function holdRunOf(app: TestApplication, held: typeof BOOKS) {
  const { promise, resolve } = Promise.withResolvers<FakeEnding>();
  app.world.onRun = ({ workspace }) => (workspace.stream === held ? promise : DONE);
  return { letGo: () => resolve(DONE) };
}

describe("a plain boros run", () => {
  it("ends at once under a pause, and starts nothing", async () => {
    const app = await shopWithTwoStreams();
    await giveOrderToPause(app, ON_SHOP);
    await workUntilToldToStop(app, dataDir, false, waitForEver());
    expect(app.world.requests).toEqual([]);
    expect(await statusesOf(app)).toEqual(["ready", "ready"]);
  });

  it("ends under a drain when the last stream that goes on has ended, and leaves the others waiting", async () => {
    const app = await shopWithTwoStreams();
    await giveOrderToDrain(app, ON_SHOP, [BOOKS]);
    await workUntilToldToStop(app, dataDir, false, waitForEver());
    expect(await statusesOf(app)).toEqual(["merged", "ready"]);
  });

  it("does not wait for the order to be lifted, and reads nothing beside its work", async () => {
    const app = await shopWithTwoStreams();
    const setTimer = vi.spyOn(globalThis, "setTimeout");
    await giveOrderToPause(app, ON_SHOP);
    await workUntilToldToStop(app, dataDir, false, waitForEver());
    expect(setTimer).not.toHaveBeenCalled();
    setTimer.mockRestore();
  });
});

describe("a boros run that waits", () => {
  it("stays under a pause, and carries out the work once another process gave the way back", async () => {
    const app = await shopWithTwoStreams();
    await giveOrderToPause(app, ON_SHOP);
    const reading = vi.spyOn(app.store, "transaction");
    let hasEnded = false;
    const working = workUntilToldToStop(app, dataDir, true, waitForEver()).then(() => {
      hasEnded = true;
    });
    await waitOnTheClockUntil(() => reading.mock.calls.length > 0);
    const other = testApplication({ store: app.store });
    await waitOnTheClockUntil(async () => {
      const read = reading.mock.calls.length;
      await new Promise((resolve) => setImmediate(resolve));
      return reading.mock.calls.length === read;
    });
    expect([hasEnded, app.world.requests]).toEqual([false, []]);

    await giveOrderToGoOn(other, ON_SHOP);
    await working;
    expect(await statusesOf(app)).toEqual(["merged", "merged"]);
  });

  it("starts nothing more once another process drained the project, and what waited once it went on", async () => {
    const app = testApplication({ clock: CLOCK });
    await plan(app, BOOKS, oneStep);
    const held = holdRunOf(app, BOOKS);
    const working = workUntilToldToStop(app, dataDir, true, waitForEver());
    await waitOnTheClockUntil(() => app.world.requests.length === 1);

    const other = testApplication({ store: app.store });
    expect(await giveOrderToDrain(other, ON_SHOP, [])).toMatchObject({ streams: { goingOn: 1, waiting: 0 } });
    await plan(app, MAPS, oneStep);
    await giveOrderToGoOn(other, ON_SHOP);
    await waitOnTheClockUntil(() => isMerged(app, MAPS));
    expect(await isMerged(app, BOOKS)).toBe(false);
    held.letGo();
    await working;
    expect(await statusesOf(app)).toEqual(["merged", "merged"]);
  });

  it("ends its watch and gives the data folder back when it is told to stop under a pause", async () => {
    const app = await shopWithTwoStreams();
    await giveOrderToPause(app, ON_SHOP);
    const told = Promise.withResolvers<void>();
    const setTimer = vi.spyOn(globalThis, "setTimeout");
    const clearTimer = vi.spyOn(globalThis, "clearTimeout");
    const timersOfWatch = () =>
      setTimer.mock.results.filter((_timer, place) => setTimer.mock.calls[place]?.[1] === WATCHING_EVERY_MS);
    const working = workUntilToldToStop(app, dataDir, true, told.promise);
    await waitOnTheClockUntil(() => timersOfWatch().length > 0);
    told.resolve();
    await working;
    expect(clearTimer.mock.calls).toContainEqual([timersOfWatch().at(-1)?.value]);
    vi.restoreAllMocks();
    expect(app.world.requests).toEqual([]);
    await giveOrderToGoOn(app, ON_SHOP);
    await workUntilToldToStop(app, dataDir, false, waitForEver());
    expect(await statusesOf(app)).toEqual(["merged", "merged"]);
  });
});

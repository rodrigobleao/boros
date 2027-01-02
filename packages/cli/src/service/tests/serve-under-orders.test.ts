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
} from "@boros/application/testing";
import { StreamIdSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLOCK } from "../../commands/compose.ts";
import { openApisWithoutPort } from "../../testing/api-without-port.ts";
import { waitOnTheClockUntil } from "../../testing/clock-wait.ts";
import { scopeOf } from "../../testing/hold-back-bench.ts";
import { afterAPaceOf } from "../../testing/witness.ts";
import { type Serving, serve } from "../serve.ts";

vi.mock("@boros/jobs", async (actual) => ({
  ...(await actual<object>()),
  ownStart: () => "Tue Dec 29 05:42:53 2026",
}));

const POLL_MS = 10;
const ON_SHOP = scopeOf(TEST_PROJECT);
const [BOOKS, MAPS, PENS] = [
  StreamIdSchema.parse("books"),
  StreamIdSchema.parse("maps"),
  StreamIdSchema.parse("pens"),
];
const DONE: FakeEnding = { kind: "succeeded", summary: "done" };

let dataDir: string;
let serving: Serving | undefined;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "boros-serve-under-orders-"));
  openApisWithoutPort();
});
afterEach(async () => {
  await serving?.close();
  serving = undefined;
  vi.restoreAllMocks();
  rmSync(dataDir, { recursive: true, force: true });
});

async function serveAtPace(app: TestApplication): Promise<void> {
  serving = await serve(app, dataDir, { tokens: [] }, "127.0.0.1:0", undefined, undefined, POLL_MS);
}

const isMerged = async (app: TestApplication, stream: typeof BOOKS) =>
  (await statusOf(app, stream)).status === "merged";

describe("a boros that serves, and orders of another process", () => {
  it("goes on once the way back is given, though that moves no log and nothing else wakes it", async () => {
    const app = testApplication({ clock: CLOCK });
    await plan(app, BOOKS, oneStep);
    const other = testApplication({ store: app.store });
    await giveOrderToPause(other, ON_SHOP);
    await serveAtPace(app);
    await afterAPaceOf(POLL_MS, waitOnTheClockUntil);
    expect(app.world.requests).toEqual([]);

    await giveOrderToGoOn(other, ON_SHOP);
    await waitOnTheClockUntil(() => isMerged(app, BOOKS));
  });

  it("starts at once what a changed drain lets start, while the run of another stream goes on", async () => {
    const app = testApplication({ clock: CLOCK });
    await plan(app, BOOKS, oneStep);
    const run = Promise.withResolvers<FakeEnding>();
    app.world.onRun = ({ workspace }) => (workspace.stream === BOOKS ? run.promise : DONE);
    await serveAtPace(app);
    await waitOnTheClockUntil(() => app.world.requests.length === 1);

    const other = testApplication({ store: app.store });
    await giveOrderToDrain(other, ON_SHOP, []);
    await plan(app, MAPS, oneStep);
    await plan(app, PENS, oneStep);
    await afterAPaceOf(POLL_MS, waitOnTheClockUntil);
    expect(app.world.requests).toHaveLength(1);

    await giveOrderToDrain(other, ON_SHOP, [PENS]);
    await waitOnTheClockUntil(() => isMerged(app, PENS));
    expect((await statusOf(app, MAPS)).status).toBe("ready");
    run.resolve(DONE);
    await waitOnTheClockUntil(() => isMerged(app, BOOKS));
  });
});

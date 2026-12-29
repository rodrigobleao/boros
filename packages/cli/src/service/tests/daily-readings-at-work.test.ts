import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  finding,
  listTroubles,
  parkedStream,
  projectToRead,
  RecordedTroubles,
  TEST_PROJECT,
  waitForEver,
} from "@boros/application/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RequestSchema, submit, work, workUntilToldToStop } from "../../commands/commands.ts";
import { waitOnTheClockUntil } from "../../testing/clock-wait.ts";
import { afterAPaceOf } from "../../testing/witness.ts";
import { type Serving, serve } from "../serve.ts";

const POLL_MS = 10;

let dataDir: string;
let serving: Serving | undefined;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "boros-daily-readings-"));
});
afterEach(async () => {
  await serving?.close();
  serving = undefined;
  rmSync(dataDir, { recursive: true, force: true });
});

async function shopWithDayToRead() {
  const stopped = parkedStream("books", undefined, undefined, "attempts_exhausted");
  const shop = await projectToRead([stopped], [finding()]);
  const troubles = new RecordedTroubles();
  const countLooks = () =>
    troubles.told.filter(({ about }) => about === "the daily reading of the project shop").length;
  return { ...shop, app: { ...shop.app, troubles }, countLooks };
}

const READ_ONCE = [{ opened: [], reading: { kind: "read", findings: [{ streams: ["books"] }] } }];

describe("a boros that serves", () => {
  it("takes the daily reading that is due as it starts, opens nothing from it, and looks for none once it is closed", async () => {
    const { app, asked, looks, countLooks } = await shopWithDayToRead();
    const open = await serve(app, dataDir, { tokens: [] }, "127.0.0.1:0", undefined, POLL_MS);
    serving = open;
    await waitOnTheClockUntil(() => countLooks() > 2);
    expect(asked()).toHaveLength(1);
    expect(await looks()).toMatchObject(READ_ONCE);
    expect(await app.store.transaction((tx) => tx.streams())).toEqual(["books"]);

    await open.close();
    serving = undefined;
    const looked = countLooks();
    await afterAPaceOf(POLL_MS, waitOnTheClockUntil);
    expect(countLooks()).toBe(looked);
  });

  it("looks for a daily reading once as it starts, and not again before its pace has passed", async () => {
    const { app, countLooks } = await shopWithDayToRead();
    serving = await serve(app, dataDir, { tokens: [] }, "127.0.0.1:0");
    await waitOnTheClockUntil(() => countLooks() > 0);
    await afterAPaceOf(POLL_MS, waitOnTheClockUntil);
    expect(countLooks()).toBe(1);
  });
});

describe("boros run", () => {
  const steps = [{ title: "Draw the maps", instructions: "Draw them." }];
  const request = RequestSchema.parse({ intent: "Sell maps.", stream: "maps", steps });

  it("takes a daily reading that is due before it works", async () => {
    const { app, looks } = await shopWithDayToRead();
    await submit(app, TEST_PROJECT, request);
    await work(app, dataDir);
    expect(app.world.requests[0]?.purpose).toBe("propose");
    expect(app.world.log).toContain("merge maps");
    expect(await looks()).toMatchObject(READ_ONCE);
  });

  it("ends with no trouble and works at nothing when it is told to stop while the reading goes on", async () => {
    const { app, asked, looks } = await shopWithDayToRead();
    app.world.onPropose = waitForEver;
    await submit(app, TEST_PROJECT, request);
    const told = Promise.withResolvers<void>();
    const working = workUntilToldToStop(app, dataDir, false, told.promise);
    await waitOnTheClockUntil(() => asked().length === 1);

    told.resolve();
    await working;

    expect(listTroubles(app.troubles)).toEqual([]);
    expect(await looks()).toEqual([]);
    expect(app.world.requests).toHaveLength(1);
  });

  it("works all the same when the reading fails", async () => {
    const { app, looks } = await shopWithDayToRead();
    app.world.onPropose = () => {
      throw new Error("The run cannot start.");
    };
    await submit(app, TEST_PROJECT, request);
    await work(app, dataDir);
    expect(app.world.log).toContain("merge maps");
    expect(await looks()).toEqual([]);
  });
});

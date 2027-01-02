import { giveOrderToGoOn, giveOrderToPause } from "@boros/application";
import { testApplication } from "@boros/application/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { waitOnTheClockUntil } from "../../testing/clock-wait.ts";
import { afterAPaceOf } from "../../testing/witness.ts";
import { startWaitOfRun, type WaitOfRun } from "../wait-of-run.ts";
import { Wakes } from "../wakes.ts";

const POLL_MS = 10;
const NEVER_IN_A_TEST_MS = 3_600_000;
const ON_ALL = { kind: "installation" } as const;

let waitOfRun: WaitOfRun | undefined;
afterEach(async () => {
  await waitOfRun?.stop();
  waitOfRun = undefined;
});

async function startOver(app: ReturnType<typeof testApplication>, watchingEveryMs = POLL_MS) {
  const started = await startWaitOfRun(app, new Wakes(), watchingEveryMs);
  waitOfRun = started;
  return started;
}

describe("the wait of a run that was told to wait", () => {
  it("is over when nothing will wake the work and no order stands", async () => {
    const { wait } = await startOver(testApplication({}));
    expect(await wait(undefined)).toBe(false);
  });

  it("lasts for the time given, and then the work looks again", async () => {
    const { wait } = await startOver(testApplication({}));
    const setTimer = vi.spyOn(globalThis, "setTimeout");
    expect(await wait(POLL_MS + 1)).toBe(true);
    expect(setTimer.mock.calls.map(([, ms]) => ms)).toContain(POLL_MS + 1);
    setTimer.mockRestore();
  });

  it("goes on while an order stands, with no time to wait for, and ends once another process lifts it", async () => {
    const app = testApplication({});
    await giveOrderToPause(app, ON_ALL);
    const { wait } = await startOver(app);
    const answers: boolean[] = [];
    const waited = Promise.resolve(wait(undefined)).then((again) => answers.push(again));
    await afterAPaceOf(POLL_MS, waitOnTheClockUntil);
    expect(answers).toEqual([]);

    await giveOrderToGoOn(testApplication({ store: app.store }), ON_ALL);
    await waited;
    expect(answers).toEqual([true]);
    expect(await wait(undefined)).toBe(true);
    expect(await wait(undefined)).toBe(false);
  });

  it("works again, and does not end, when the order was lifted between the last pass and the wait", async () => {
    const app = testApplication({});
    await giveOrderToPause(app, ON_ALL);
    const { wait } = await startOver(app, NEVER_IN_A_TEST_MS);
    await giveOrderToGoOn(app, ON_ALL);
    expect(await wait(undefined)).toBe(true);
    expect(await wait(undefined)).toBe(false);
  });

  it("raises its signal for an order of another process while work is under way", async () => {
    const app = testApplication({});
    const { asked } = await startOver(app);
    let hasSignalled = false;
    void asked?.().then(() => {
      hasSignalled = true;
    });
    await afterAPaceOf(POLL_MS, waitOnTheClockUntil);
    expect(hasSignalled).toBe(false);
    await giveOrderToPause(testApplication({ store: app.store }), ON_ALL);
    await waitOnTheClockUntil(() => hasSignalled);
  });

  it("reads the store no more once it is stopped", async () => {
    const app = testApplication({});
    const reading = vi.spyOn(app.store, "transaction");
    const { stop } = await startOver(app);
    await waitOnTheClockUntil(() => reading.mock.calls.length > 2);
    await stop();
    const read = reading.mock.calls.length;
    await afterAPaceOf(POLL_MS, waitOnTheClockUntil);
    expect(reading.mock.calls).toHaveLength(read);
  });
});

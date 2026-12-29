import type { WorkStore } from "@boros/application";
import {
  type FakeEnding,
  FakeInbox,
  finding,
  historyOf,
  listTroubles,
  oneStep,
  parkedStream,
  plan,
  projectToRead,
  RecordedTroubles,
  statusOf,
  stream,
  TEST_PROJECT,
  testApplication,
  waitForEver,
  waitingRequest,
} from "@boros/application/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CLOCK } from "../../commands/compose.ts";
import { waitOnTheClockUntil } from "../../testing/clock-wait.ts";
import { type BorosOfTest, ClosingBench } from "../../testing/closing-bench.ts";
import { type Serving, serve } from "../serve.ts";

let bench: ClosingBench;
let serving: Serving | undefined;
beforeEach(() => {
  bench = new ClosingBench();
});
afterEach(async () => {
  await serving?.close();
  serving = undefined;
  bench.remove();
});

async function serveBoros({ app }: Pick<BorosOfTest, "app">): Promise<Serving> {
  serving = await serve(app, bench.dataDir, { tokens: [] }, "127.0.0.1:0");
  return serving;
}

const readPending = (store: WorkStore) => store.transaction((tx) => tx.pendingEffects());

async function finishWithNextBoros(closed: BorosOfTest): Promise<void> {
  const next = bench.openNextBoros(closed);
  const open = await serveBoros(next);
  await waitOnTheClockUntil(async () => (await statusOf(next.app, stream)).status === "merged");
  await waitOnTheClockUntil(async () => (await readPending(next.store)).length === 0);
  await open.close();
  serving = undefined;
  next.store.close();
  const { log, requests } = next.app.world;
  expect(requests).toHaveLength(1);
  expect(log.filter((line) => line.startsWith("commit"))).toHaveLength(1);
  expect(log.filter((line) => line.startsWith("merge"))).toHaveLength(1);
  expect(listTroubles(next.troubles)).toEqual([]);
}

function waitForRun({ app }: BorosOfTest) {
  const run = Promise.withResolvers<FakeEnding>();
  app.world.onRun = () => run.promise;
  return {
    isWaitedFor: () => app.world.requests.length === 1,
    endWorkOutside: () => run.resolve({ kind: "succeeded", summary: "done" }),
  };
}

function waitForGates({ app }: BorosOfTest) {
  const { onGates } = app.world;
  app.world.onGates = waitForEver;
  return {
    isWaitedFor: () => app.world.rounds.length === 1,
    endWorkOutside: () => {
      app.world.onGates = onGates;
    },
  };
}

function waitForChecks() {
  bench.checks.holdNext(1);
  return { isWaitedFor: () => bench.checks.judged.length === 1, endWorkOutside: () => bench.checks.letGo() };
}

describe("a boros that serves and is closed", () => {
  it.each([
    ["a run", waitForRun],
    ["a round of gates", waitForGates],
    ["the checks of the forge", waitForChecks],
  ])(
    "while it waits for %s does not wait for its end, and the next one finishes the stream",
    async (_, wait) => {
      const boros = await bench.openBorosWithStreamAsked();
      const { isWaitedFor, endWorkOutside } = wait(boros);
      const open = await serveBoros(boros);
      await waitOnTheClockUntil(() => isWaitedFor() && open.passes().underWay === undefined);
      const [events, pending] = [await historyOf(boros.app, stream), await readPending(boros.store)];
      expect(pending).toHaveLength(1);

      await bench.closeSeeingLockHeldDuringPass(boros, open);
      serving = undefined;
      endWorkOutside();
      await waitOnTheClockUntil(async () =>
        (await boros.app.world.list()).every(({ kind }) => kind === "gates"),
      );

      const left = bench.openNextBoros(boros);
      expect(await historyOf(left.app, stream)).toEqual(events);
      expect(await readPending(left.store)).toEqual(pending);
      left.store.close();
      expect(listTroubles(boros.troubles)).toEqual([]);
      await finishWithNextBoros(boros);
      expect(listTroubles(boros.troubles)).toEqual([]);
    },
  );

  it("during a commit lets it end and records it, and the next one finishes the stream", async () => {
    const boros = await bench.openBorosWithStreamAsked();
    const { world } = boros.app;
    const seal = world.seal.bind(world);
    const committing = Promise.withResolvers<void>();
    const letGo = Promise.withResolvers<void>();
    world.seal = async (...asked) => {
      committing.resolve();
      await letGo.promise;
      return seal(...asked);
    };
    const open = await serveBoros(boros);
    await committing.promise;
    await waitOnTheClockUntil(() => open.passes().underWay === undefined);

    let hasClosed = false;
    const closing = open.close().then(() => {
      hasClosed = true;
    });
    serving = undefined;
    const lookedAt = new Set<number>();
    await waitOnTheClockUntil(() => {
      const { underWay } = open.passes();
      if (underWay) lookedAt.add(underWay.pass);
      return lookedAt.size > 0 && bench.isLockHeld();
    });
    expect(hasClosed).toBe(false);
    letGo.resolve();
    await closing;
    expect(bench.isLockHeld()).toBe(false);

    expect((await statusOf(boros.app, stream)).status).toBe("checking");
    expect(listTroubles(boros.troubles)).toEqual([]);
    boros.store.close();
    await finishWithNextBoros(boros);
  });

  it("with nothing under way closes, and tells nothing", async () => {
    const boros = await bench.openBorosWithStreamAsked();
    const open = await serveBoros(boros);
    await waitOnTheClockUntil(async () => (await statusOf(boros.app, stream)).status === "merged");
    await waitOnTheClockUntil(async () => (await readPending(boros.store)).length === 0);
    await waitOnTheClockUntil(() => open.passes().underWay === undefined);

    await open.close();
    serving = undefined;

    expect(bench.isLockHeld()).toBe(false);
    expect(listTroubles(boros.troubles)).toEqual([]);
    boros.store.close();
    await finishWithNextBoros(boros);
  });

  it("while it waits for the run of a daily reading does not wait for its end, and records no reading", async () => {
    const stopped = parkedStream("books", undefined, undefined, "attempts_exhausted");
    const { app, asked, looks } = await projectToRead([stopped], [finding()]);
    const troubles = new RecordedTroubles();
    app.world.onPropose = waitForEver;
    const open = await serveBoros({ app: { ...app, troubles } });
    await waitOnTheClockUntil(() => asked().length === 1);

    await open.close();
    serving = undefined;

    expect(await looks()).toEqual([]);
    expect(listTroubles(troubles)).toEqual([]);
  });

  it("frees the lock only once a reading ended too, though its work failed, and says what failed", async () => {
    const inbox = new FakeInbox();
    inbox.ask(TEST_PROJECT, waitingRequest(1, "Sell maps"));
    const acknowledged = Promise.withResolvers<void>();
    inbox.onAcknowledge = () => acknowledged.promise;
    const state = { isBroken: false };
    const tell = () => {
      if (state.isBroken) throw new Error("Nothing can be told.");
    };
    const app = testApplication({ inbox, clock: CLOCK, troubles: { tell, hearEachTelling: () => () => {} } });
    app.world.onRun = waitForEver;
    const open = await serveBoros({ app });
    await waitOnTheClockUntil(() => inbox.acknowledgements.length === 1);
    await plan(app, stream, oneStep);
    await waitOnTheClockUntil(() => app.world.requests.length > 0 && open.passes().underWay === undefined);

    state.isBroken = true;
    const closing = open.close().catch((failure: unknown) => failure);
    serving = undefined;
    await waitOnTheClockUntil(async () => (await app.world.list()).length > 0);
    await waitOnTheClockUntil(() => open.passes().underWay === undefined);
    expect(bench.isLockHeld()).toBe(true);
    acknowledged.resolve();

    expect(await closing).toEqual(new Error("Nothing can be told."));
    expect(bench.isLockHeld()).toBe(false);
  });
});

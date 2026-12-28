import { MS_PER_MINUTE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { Awaitable, WorkTransaction } from "../../ports.ts";
import { runUntilIdle } from "../../service/run.ts";
import { handClock } from "../../testing/clocks.ts";
import { FakeWorld, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { letWorkSettle, oneStep, plan, statusOf, stream } from "../../testing/requests.ts";
import { stopQueue } from "../../testing/stopped-queues.ts";

class StoreSlowToSayNothingIsLeft extends MemoryStore {
  beforeSayingNothingIsLeft = async () => {};

  override async transaction<Value>(work: (tx: WorkTransaction) => Awaitable<Value>): Promise<Value> {
    const answer = await super.transaction(work);
    if (Array.isArray(answer) && answer.length === 0) await this.beforeSayingNothingIsLeft();
    return answer;
  }
}

describe("the work of a stream that ends while the store is read", () => {
  it("is followed by what it left to do, though that reading saw nothing left", async () => {
    const world = new FakeWorld();
    const store = new StoreSlowToSayNothingIsLeft();
    const app = testApplication({ world, store });
    const runBegan = Promise.withResolvers<void>();
    const runEnded = Promise.withResolvers<void>();
    world.onRun = async () => {
      runBegan.resolve();
      store.beforeSayingNothingIsLeft = endRunBeforeAnswering;
      await runEnded.promise;
      return { kind: "succeeded", summary: "done" };
    };
    let readingsThatSawNothing = 0;
    const endRunBeforeAnswering = async () => {
      readingsThatSawNothing += 1;
      store.beforeSayingNothingIsLeft = async () => {};
      runEnded.resolve();
      await letWorkSettle();
    };
    await plan(app, stream, oneStep);
    const news = [runBegan.promise];
    await runUntilIdle(app, () => news.shift() ?? new Promise(() => {}));

    expect(readingsThatSawNothing).toBe(1);
    expect(await statusOf(app, stream)).toMatchObject({ status: "merged" });
  });

  it("is followed by the streams of a stopped queue, when it is the rehearsal that passed", async () => {
    const store = new StoreSlowToSayNothingIsLeft();
    const clock = handClock();
    const app = testApplication({ store, clock });
    await stopQueue(app, undefined, { since: clock.now() });
    await plan(app, stream, oneStep);
    const rehearsalBegan = Promise.withResolvers<void>();
    const rehearsalEnded = Promise.withResolvers<{ kind: "passed" }>();
    app.world.onGates = ({ workspace }) => {
      if (workspace.stream === stream) return { kind: "passed" };
      rehearsalBegan.resolve();
      store.beforeSayingNothingIsLeft = async () => {
        store.beforeSayingNothingIsLeft = async () => {};
        rehearsalEnded.resolve({ kind: "passed" });
        await letWorkSettle();
      };
      return rehearsalEnded.promise;
    };
    clock.advance(10 * MS_PER_MINUTE);
    const news = [rehearsalBegan.promise];
    await runUntilIdle(app, () => news.shift() ?? new Promise(() => {}));
    expect(await statusOf(app, stream)).toMatchObject({ status: "merged" });
  });
});

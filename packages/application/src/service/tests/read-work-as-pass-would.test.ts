import type { StreamId } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { WorkStore, WorkTransaction } from "../../ports.ts";
import { TEST_POLICY, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { ON_SHOP } from "../../testing/orders-to-hold-back.ts";
import { pauseOn } from "../../testing/pauses-given.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "../../testing/requests.ts";
import { RecordedTroubles } from "../../testing/troubles.ts";
import { spoil, WHY_TOO_LONG } from "../../testing/unreadable.ts";
import { readWorkAsPassWould, runUntilIdle, startReadyStreams } from "../run.ts";

const BROKEN = "The rows cannot be read.";

function storeOver(memory: MemoryStore, change: (tx: WorkTransaction) => Partial<WorkTransaction>) {
  const store: WorkStore = {
    close: () => {},
    transaction: (work) =>
      memory.transaction((tx) => {
        const changed = change(tx);
        return work(
          new Proxy(tx, {
            get: (target, name) => {
              const found = Reflect.get(name in changed ? changed : target, name);
              return typeof found === "function" ? found.bind(target) : found;
            },
          }),
        );
      }),
  };
  return store;
}

const refuseToRead = () => {
  throw new Error(BROKEN);
};

async function leaveEffectThatWaits() {
  const memory = new MemoryStore();
  const app = testApplication({ store: memory });
  await plan(app, stream, oneStep);
  await startReadyStreams(app);
  return { memory, app };
}

describe("the reading of the work that carries nothing out", () => {
  it("leaves the events, the effects and the world as they were, and reads the logs of the open streams", async () => {
    const { memory, app } = await leaveEffectThatWaits();
    const readPending = () => memory.transaction((tx) => tx.pendingEffects());
    const before = [await historyOf(app, stream), await readPending(), [...app.world.log]];
    const read: StreamId[] = [];
    const store = storeOver(memory, (tx) => ({
      eventsOf: (id) => {
        read.push(id);
        return tx.eventsOf(id);
      },
    }));

    await readWorkAsPassWould({ policy: TEST_POLICY, store, troubles: new RecordedTroubles() });

    expect(read).toContain(stream);
    expect(await readPending()).toHaveLength(1);
    expect([await historyOf(app, stream), await readPending(), [...app.world.log]]).toEqual(before);
  });

  it("tells of a log that cannot be read, as a pass does, and reads the rest", async () => {
    const { memory } = await leaveEffectThatWaits();
    await spoil(memory, stream);
    const troubles = new RecordedTroubles();

    await readWorkAsPassWould({ policy: TEST_POLICY, store: memory, troubles });

    expect(troubles.told).toEqual([
      { about: `the log of the stream ${stream}`, wrong: [expect.stringContaining(WHY_TOO_LONG)] },
    ]);
  });

  it("ends well when the project of an effect that waits is paused", async () => {
    const { memory, app } = await leaveEffectThatWaits();
    await pauseOn(app, ON_SHOP);
    const troubles = new RecordedTroubles();

    await expect(
      readWorkAsPassWould({ policy: TEST_POLICY, store: memory, troubles }),
    ).resolves.toBeUndefined();

    expect(troubles.told.flatMap(({ wrong }) => wrong)).toEqual([]);
  });

  it("ends well when a stream waits for its turn to enter the trunk", async () => {
    const { memory, app } = await leaveEffectThatWaits();
    app.world.onIntegrate = () => {
      throw new Error("The remote did not answer.");
    };
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("integrating");
    const troubles = new RecordedTroubles();

    await expect(
      readWorkAsPassWould({ policy: TEST_POLICY, store: memory, troubles }),
    ).resolves.toBeUndefined();
  });

  it.each<[string, Partial<WorkTransaction>]>([
    ["the open streams", { openStreams: refuseToRead }],
    ["the effects that wait", { pendingEffects: refuseToRead }],
  ])("fails when %s cannot be read", async (_what, refused) => {
    const { memory } = await leaveEffectThatWaits();
    const store = storeOver(memory, () => refused);

    await expect(
      readWorkAsPassWould({ policy: TEST_POLICY, store, troubles: new RecordedTroubles() }),
    ).rejects.toThrow(BROKEN);
  });
});

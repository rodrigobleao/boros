import { describe, expect, it } from "vitest";
import { testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { SHOP_OF_ACME } from "../../testing/orders-to-hold-back.ts";
import { historyOf, oneStep, plan, stream } from "../../testing/requests.ts";
import { RecordedTroubles } from "../../testing/troubles.ts";
import { spoil } from "../../testing/unreadable.ts";
import { readOpenStreams } from "../open-streams.ts";

describe("the streams that are open", () => {
  it("are read with their log, their state and where they belong, but for one whose log cannot be read, which is told", async () => {
    const store = new MemoryStore();
    const troubles = new RecordedTroubles();
    const app = testApplication({ store, troubles });
    await plan(app, stream, oneStep);
    const readOpen = () => store.transaction((tx) => readOpenStreams(tx, troubles));
    expect(await readOpen()).toMatchObject([
      { id: stream, state: { status: "ready" }, origin: SHOP_OF_ACME, history: await historyOf(app, stream) },
    ]);
    expect(troubles.told.flatMap(({ wrong }) => wrong)).toEqual([]);

    await spoil(store, stream);
    expect(await readOpen()).toEqual([]);
    expect(troubles.told.flatMap(({ wrong }) => wrong)).toHaveLength(1);
  });
});

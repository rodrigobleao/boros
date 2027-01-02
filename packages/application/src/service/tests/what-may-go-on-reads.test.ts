import type { StreamId } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { readOpenStreams } from "../../log/open-streams.ts";
import { ask, carryingAtMost, shop, threeSteps } from "../../testing/divided.ts";
import { testApplication } from "../../testing/fakes.ts";
import { drainOn, ON_SHOP } from "../../testing/orders-to-hold-back.ts";
import { sayUrgency } from "../../testing/urgency.ts";
import { NOTHING_UNDER_WAY, readWhatMayGoOn } from "../what-may-go-on.ts";

describe("the logs read beside the open streams to find what may go on", () => {
  it("are none when nothing is urgent, and one for a divided stream that is urgent and that a drain names", async () => {
    const app = testApplication({ policy: carryingAtMost(1) });
    await ask(app, shop, { steps: threeSteps });
    const readBesideOpen = () =>
      app.store.transaction(async (tx) => {
        const logsRead: StreamId[] = [];
        const open = await readOpenStreams(tx);
        const eventsOf = (id: StreamId) => {
          logsRead.push(id);
          return tx.eventsOf(id);
        };
        await readWhatMayGoOn({ ...tx, eventsOf }, open, NOTHING_UNDER_WAY, app.policy);
        return logsRead;
      });
    expect(await readBesideOpen()).toEqual([]);

    await sayUrgency(app, shop, true);
    await drainOn(app, ON_SHOP, shop);
    expect(await readBesideOpen()).toEqual([shop]);
  });
});

import { InstantSchema, MS_PER_MINUTE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { nextWake, runUntilIdle } from "../../service/run.ts";
import { TEST_PROJECT } from "../../testing/fakes.ts";
import { letWorkSettle, statusOf, until } from "../../testing/requests.ts";
import { NOTICE, shopThatTells } from "../../testing/shop-that-tells.ts";
import {
  abortGatesOf,
  ofBlog,
  planInBlog,
  readStopsOf,
  withBlogBesideShop,
} from "../../testing/stopped-queues.ts";
import { handWakeTimers } from "../../testing/wake-timers.ts";
import type { QueueStopNotice } from "../queue-stop-notice.ts";

const PACE_MS = 10 * MS_PER_MINUTE;
const NOT_TAKEN =
  "The queue of the project shop was stopped, so its owner was to be told. The notice was not taken, and is sent again at the pace of the rehearsals while the stop stands. The receiver is away.";

const failToReachReceiver = () => {
  throw new Error("The receiver is away.");
};

describe("a stop of the queue whose receiver is away", () => {
  it("stops no work, is tried again at the pace of the rehearsals and no sooner, and is told once when the receiver is back", async () => {
    const { app: alone, clock, lastToldOf, stopUntold } = shopThatTells();
    const app = withBlogBesideShop(alone);
    const tried: QueueStopNotice[] = [];
    app.world.onNoticeOfQueueStop = (notice) => {
      tried.push(notice);
      failToReachReceiver();
    };
    abortGatesOf(app, (id) => id !== ofBlog);
    const halfPaceMs = PACE_MS / 2;
    clock.advance(halfPaceMs);
    await stopUntold(TEST_PROJECT, "stop-1", InstantSchema.parse(clock.now() - halfPaceMs));
    await planInBlog(app);
    await runUntilIdle(app);
    const triedAt = clock.now();
    expect((await statusOf(app, ofBlog)).status).toBe("merged");
    expect(lastToldOf(NOTICE)).toEqual([NOT_TAKEN]);
    expect(await readStopsOf(app)).toMatchObject([{ lastNoticeNotTakenAt: triedAt }]);
    expect((await readStopsOf(app))[0]?.ownerToldAt).toBeUndefined();

    clock.advance(halfPaceMs);
    await runUntilIdle(app);
    expect(app.rehearsalTurns.asks).toBe(1);
    expect(await nextWake(app)).toBe(triedAt + PACE_MS);
    clock.advance(halfPaceMs - 1);
    await runUntilIdle({ ...app });
    expect(tried).toHaveLength(1);
    expect(lastToldOf(NOTICE)).toEqual([NOT_TAKEN]);
    clock.advance(1);
    await runUntilIdle({ ...app });
    expect(tried).toHaveLength(2);

    app.world.onNoticeOfQueueStop = () => {};
    clock.advance(PACE_MS);
    await runUntilIdle(app);
    expect(app.world.noticesOfQueueStops).toEqual([tried[0]]);
    expect(lastToldOf(NOTICE)).toEqual([]);
    expect(await readStopsOf(app)).toMatchObject([{ ownerToldAt: clock.now() }]);
    clock.advance(PACE_MS);
    await runUntilIdle(app);
    expect(app.world.noticesOfQueueStops).toHaveLength(1);
  });

  it("wakes the work when its next try is due, also while a run of another project lasts", async () => {
    const { app: alone, clock, stopUntold } = shopThatTells();
    const app = withBlogBesideShop(alone);
    const timers = handWakeTimers(clock);
    const lasting = Promise.withResolvers<{ kind: "succeeded"; summary: string }>();
    app.world.onRun = () => lasting.promise;
    abortGatesOf(app, (id) => id !== ofBlog);
    let tries = 0;
    app.world.onNoticeOfQueueStop = () => {
      tries++;
      failToReachReceiver();
    };
    await planInBlog(app);
    await stopUntold();
    const working = runUntilIdle(app, undefined, undefined, timers.startWakeTimer);
    await until(() => tries === 1);
    await letWorkSettle();
    for (const triesByThen of [2, 3]) {
      timers.letTimePass(PACE_MS - 1);
      await letWorkSettle();
      expect(tries).toBe(triesByThen - 1);
      timers.letTimePass(1);
      await letWorkSettle();
      expect(tries).toBe(triesByThen);
    }
    lasting.resolve({ kind: "succeeded", summary: "done" });
    await working;
  });

  it("is not tried again once the stop is over, and its trouble is over too", async () => {
    const { app, clock, lastToldOf, stopUntold } = shopThatTells();
    app.world.onNoticeOfQueueStop = failToReachReceiver;
    await stopUntold();
    await runUntilIdle(app);
    expect(lastToldOf(NOTICE)).toEqual([NOT_TAKEN]);
    app.world.onNoticeOfQueueStop = async () => {
      await until(async () => (await readStopsOf(app))[0]?.ended !== undefined);
      failToReachReceiver();
    };
    clock.advance(PACE_MS);
    await runUntilIdle(app);
    expect(lastToldOf(NOTICE)).toEqual([]);

    app.world.onNoticeOfQueueStop = () => {};
    clock.advance(PACE_MS);
    await runUntilIdle(app);
    expect(app.world.noticesOfQueueStops).toEqual([]);
    expect(await nextWake(app)).toBeUndefined();
  });
});

import { InstantSchema, MS_PER_MINUTE, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { nextWake, runUntilIdle } from "../../service/run.ts";
import { sequentialIds } from "../../testing/clocks.ts";
import { startBorosThatCloses } from "../../testing/closing-boros.ts";
import { callsIn, everyDeath, mortal } from "../../testing/deaths.ts";
import { NOTICE_OF_DRAIN_OF_SHOP, shopThatIsDrained } from "../../testing/drains-told.ts";
import { testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import {
  drainOn,
  liftDrainOn,
  ON_INSTALLATION,
  ON_SHOP,
  readOrdersIn,
} from "../../testing/orders-to-hold-back.ts";
import { letWorkSettle, oneStep, plan, statusOf, until } from "../../testing/requests.ts";
import { ofBlog, planInBlog, withBlogBesideShop } from "../../testing/stopped-queues.ts";
import { handWakeTimers } from "../../testing/wake-timers.ts";
import type { DrainEndedNotice } from "../drain-notice.ts";

const held = StreamIdSchema.parse("held-back");
const PACE_MS = 10 * MS_PER_MINUTE;
const NOT_TAKEN =
  "The drain of the project shop has nothing left under way, so its owner was to be told. The notice was not taken, and is sent again at the pace of the notices of a stopped queue while the drain stands. The receiver is away.";

const failToReachReceiver = () => {
  throw new Error("The receiver is away.");
};

describe("a drain whose receiver is away", () => {
  it("stops no work, is tried again at the pace and no sooner, by a boros that starts again too, and is told once, the same", async () => {
    const { app: alone, clock, troubles } = shopThatIsDrained();
    const app = withBlogBesideShop(alone);
    const tried: DrainEndedNotice[] = [];
    app.world.onNoticeOfDrain = (notice) => {
      tried.push(notice);
      failToReachReceiver();
    };
    await plan(app, held, oneStep);
    await drainOn(app, ON_SHOP);
    clock.advance(5);
    const triedAt = clock.now();
    await planInBlog(app);
    await runUntilIdle(app);
    expect((await statusOf(app, ofBlog)).status).toBe("merged");
    expect(troubles.lastToldOf(NOTICE_OF_DRAIN_OF_SHOP)).toEqual([NOT_TAKEN]);
    expect(await readOrdersIn(app.store, ON_SHOP)).toMatchObject([{ lastNoticeNotTakenAt: triedAt }]);
    expect((await readOrdersIn(app.store, ON_SHOP))[0]).not.toHaveProperty("ownerToldAt");
    expect(await nextWake(app)).toBe(triedAt + PACE_MS);

    clock.advance(PACE_MS - 1);
    await runUntilIdle({ ...app });
    expect(tried).toHaveLength(1);
    expect(troubles.lastToldOf(NOTICE_OF_DRAIN_OF_SHOP)).toEqual([NOT_TAKEN]);
    clock.advance(1);
    await runUntilIdle({ ...app });
    expect(tried).toHaveLength(2);

    app.world.onNoticeOfDrain = () => {};
    clock.advance(PACE_MS);
    await runUntilIdle(app);
    expect(app.world.noticesOfDrains).toEqual([tried[0]]);
    expect(tried[1]).toEqual(tried[0]);
    expect(troubles.lastToldOf(NOTICE_OF_DRAIN_OF_SHOP)).toEqual([]);
    expect(await readOrdersIn(app.store, ON_SHOP)).toMatchObject([{ ownerToldAt: clock.now() }]);
    expect(await nextWake(app)).toBeUndefined();
  });

  it("wakes the work when its next try is due, also while a run of another project lasts", async () => {
    const { app: alone, clock } = shopThatIsDrained();
    const app = withBlogBesideShop(alone);
    const timers = handWakeTimers(clock);
    const lasting = Promise.withResolvers<{ kind: "succeeded"; summary: string }>();
    app.world.onRun = () => lasting.promise;
    let tries = 0;
    app.world.onNoticeOfDrain = () => {
      tries++;
      failToReachReceiver();
    };
    await planInBlog(app);
    await drainOn(app, ON_SHOP);
    const working = runUntilIdle(app, undefined, undefined, timers.startWakeTimer);
    await until(() => tries === 1);
    await letWorkSettle();
    timers.letTimePass(PACE_MS - 1);
    await letWorkSettle();
    expect(tries).toBe(1);
    timers.letTimePass(1);
    await letWorkSettle();
    expect(tries).toBe(2);
    lasting.resolve({ kind: "succeeded", summary: "done" });
    await working;
  });

  it("is not tried again and wakes nobody once the drain is lifted, and its trouble is over", async () => {
    const { app, clock, troubles } = shopThatIsDrained();
    app.world.onNoticeOfDrain = failToReachReceiver;
    await drainOn(app, ON_INSTALLATION);
    await runUntilIdle(app);
    const subject = "the notice of the drain of the installation";
    expect(troubles.lastToldOf(subject)).toEqual([NOT_TAKEN.replace("the project shop", "the installation")]);
    await liftDrainOn(app, ON_INSTALLATION);
    app.world.onNoticeOfDrain = () => {};
    expect(await nextWake(app)).toBeUndefined();
    clock.advance(PACE_MS);
    await runUntilIdle(app);
    expect(app.world.noticesOfDrains).toEqual([]);
    expect(troubles.lastToldOf(subject)).toEqual([]);
  });
});

class StoreRefusingToKeepNotices extends MemoryStore {
  override transaction: MemoryStore["transaction"] = (work) =>
    super.transaction((tx) =>
      work({
        ...tx,
        recordOwnerToldOfOrder: () => {
          throw new Error("The database is locked.");
        },
      }),
    );
}

describe("a notice of a drain that was taken and cannot be recorded", () => {
  it("is sent once while other work goes on, and that is told as a trouble that ends no work", async () => {
    const { app: alone, troubles } = shopThatIsDrained({ store: new StoreRefusingToKeepNotices() });
    const app = withBlogBesideShop(alone);
    await planInBlog(app);
    await drainOn(app, ON_SHOP);
    await runUntilIdle(app);
    expect((await statusOf(app, ofBlog)).status).toBe("merged");
    expect(app.world.noticesOfDrains).toHaveLength(1);
    expect(troubles.lastToldOf(NOTICE_OF_DRAIN_OF_SHOP)).toEqual([
      "The drain of the project shop has nothing left under way, so its owner was to be told. What came of it could not be recorded. The database is locked.",
    ]);
    expect(await nextWake(app)).toBeUndefined();
  });
});

describe("a notice of a drain that is on its way", () => {
  it("holds up no pass, ends before a boros that closes does, and is kept as told though the drain was lifted", async () => {
    const { app: alone, clock } = shopThatIsDrained();
    const app = withBlogBesideShop(alone);
    const taken = Promise.withResolvers<void>();
    let tries = 0;
    app.world.onNoticeOfDrain = () => {
      tries++;
      return taken.promise;
    };
    await planInBlog(app);
    await drainOn(app, ON_SHOP);
    const { hasEnded, beginToClose } = startBorosThatCloses(app);
    await until(async () => (await statusOf(app, ofBlog)).status === "merged");
    await liftDrainOn(app, ON_SHOP);
    const closing = beginToClose();
    await letWorkSettle();
    expect(hasEnded()).toBe(false);
    taken.resolve();
    await closing;
    expect(tries).toBe(1);
    expect(await readOrdersIn(app.store, ON_SHOP)).toMatchObject([
      { ownerToldAt: clock.now(), liftedAt: clock.now() },
    ]);
  });
});

const CALLS_OF_A_NOTICE = 1;

describe("the process dying as the end of a drain is told", () => {
  async function leaveDrainWithNothingLeft() {
    const { app, clock } = shopThatIsDrained();
    await plan(app, held, oneStep);
    await drainOn(app, ON_SHOP);
    const { store, world } = app;
    const startBoros = (ids: string) => testApplication({ store, world, clock, ids: sequentialIds(ids) });
    return { startBoros };
  }

  it("dies at every call that the work makes: none is left out", async () => {
    const { startBoros } = await leaveDrainWithNothingLeft();
    expect(await callsIn(startBoros("first"), runUntilIdle)).toBe(CALLS_OF_A_NOTICE);
  });

  it.each([
    ...everyDeath(CALLS_OF_A_NOTICE).map((death) => ({ ...death, sent: death.moment === "before" ? 1 : 2 })),
  ])("$moment call $atCall: the next one tells it, and a second sending is the same", async (death) => {
    const { startBoros } = await leaveDrainWithNothingLeft();
    const dying = mortal(startBoros("first"), death);
    await Promise.race([runUntilIdle(dying.app), dying.died]);
    await dying.atRest();

    const survivor = startBoros("second");
    await runUntilIdle(survivor);
    const [order] = await readOrdersIn(survivor.store, ON_SHOP);
    const told = survivor.world.noticesOfDrains;
    expect(told).toHaveLength(death.sent);
    for (const notice of told) expect(notice).toEqual({ ...told[0], id: order?.id });
    expect(order?.ownerToldAt).toBe(InstantSchema.parse(survivor.clock.now()));
    expect((await statusOf(survivor, held)).status).toBe("ready");
  });
});

import { InstantSchema, MS_PER_MINUTE, PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { nextWake, runUntilIdle } from "../../service/run.ts";
import { failToReachRemote } from "../../testing/beside-lasting-run.ts";
import { recordAddressesOfNotices, shopThatIsDrained, withNoAddress } from "../../testing/drains-told.ts";
import { DONE } from "../../testing/endings.ts";
import { directoryOf, TEST_POLICY, TEST_PROJECT, type TestApplication } from "../../testing/fakes.ts";
import {
  drainNaming,
  drainOn,
  liftDrainOn,
  newOrder,
  ON_INSTALLATION,
  ON_SHOP,
  PAUSE,
  readOrdersIn,
  recordOrdersIn,
} from "../../testing/orders-to-hold-back.ts";
import { runPastPauses } from "../../testing/pauses.ts";
import { oneStep, plan, statusOf, stream, tell } from "../../testing/requests.ts";
import { BLOG, planInBlog, withBlogBesideShop } from "../../testing/stopped-queues.ts";
import { giveOrderToHoldBack } from "../give-order.ts";

const held = StreamIdSchema.parse("held-back");
const HOLD_MS = 5 * MS_PER_MINUTE;

function changeOnceDrainIsFoundOver(app: TestApplication, change: () => Promise<unknown>): Promise<string> {
  const { promise, resolve } = Promise.withResolvers<string>();
  const tellTrouble = app.troubles.tell.bind(app.troubles);
  let isFirst = true;
  app.troubles.tell = (subject, wrong) => {
    if (isFirst && subject.about === "the notice of the drain of the installation") {
      isFirst = false;
      resolve(change().then(() => "changed"));
    }
    tellTrouble(subject, wrong);
  };
  return promise;
}

describe("where the end of a drain is told", () => {
  it("is the address of its project for one of a project, whatever goes on in another", async () => {
    const { app: alone, clock } = shopThatIsDrained();
    const app = withBlogBesideShop(alone);
    const addresses = recordAddressesOfNotices(app);
    const heldUntil = InstantSchema.parse(clock.now() + HOLD_MS);
    app.world.onRun = () => ({ kind: "postponed", why: "out of quota", until: heldUntil });
    await drainOn(app, ON_SHOP);
    clock.advance(5);
    await planInBlog(app);
    await runUntilIdle(app);
    const [order] = await readOrdersIn(app.store, ON_SHOP);
    expect(addresses).toEqual([["shop", order?.id]]);
    expect(app.world.noticesOfDrains).toMatchObject([{ since: order?.since, endedAt: order?.since }]);
  });

  it("is not there yet for a drain whose named stream is held back by the drain of the installation, which is told", async () => {
    const { app } = shopThatIsDrained();
    await plan(app, stream, oneStep);
    await drainOn(app, ON_SHOP, stream);
    await drainOn(app, ON_INSTALLATION);
    await runUntilIdle(app);
    expect(app.world.noticesOfDrains).toMatchObject([{ scope: { kind: "installation" }, streamsWaiting: 1 }]);

    await liftDrainOn(app, ON_INSTALLATION);
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(app.world.noticesOfDrains.map(({ scope }) => scope.kind)).toEqual(["installation", "project"]);
  });

  it("is, once every project is done, the first project that names an address for one of the installation", async () => {
    const { app: alone, clock } = shopThatIsDrained();
    const app = { ...alone, projects: directoryOf(withNoAddress(TEST_PROJECT), BLOG) };
    const addresses = recordAddressesOfNotices(app);
    const heldUntil = InstantSchema.parse(clock.now() + HOLD_MS);
    app.world.onRun = () =>
      clock.now() < heldUntil ? { kind: "postponed", why: "out of quota", until: heldUntil } : DONE;
    await planInBlog(app);
    await runUntilIdle(app);
    await plan(app, held, oneStep);
    await drainOn(app, ON_INSTALLATION);
    await runUntilIdle(app);
    expect(addresses).toEqual([]);

    clock.advance(HOLD_MS);
    await runUntilIdle(app);
    const [order] = await readOrdersIn(app.store, ON_INSTALLATION);
    expect(addresses).toEqual([["blog", order?.id]]);
    expect(app.world.noticesOfDrains).toMatchObject([
      { scope: { kind: "installation" }, endedAt: heldUntil, streamsWaiting: 1 },
    ]);
  });

  it("is the first of two projects that name one", async () => {
    const app = withBlogBesideShop(shopThatIsDrained().app);
    const addresses = recordAddressesOfNotices(app);
    await drainOn(app, ON_INSTALLATION);
    await runUntilIdle(app);
    expect(addresses.map(([address]) => address)).toEqual(["shop"]);
  });

  it("is nowhere with no address: nothing is sent, kept or waited for, and an address that comes later gets it", async () => {
    const { app, clock } = shopThatIsDrained({ project: withNoAddress(TEST_PROJECT) });
    const addresses = recordAddressesOfNotices(app);
    for (const scope of [ON_SHOP, ON_INSTALLATION]) {
      await drainOn(app, scope);
      await runUntilIdle(app);
      expect(await nextWake(app, InstantSchema.parse(0))).toBeUndefined();
      expect(await readOrdersIn(app.store, scope)).toStrictEqual([
        { id: expect.any(String), scope, since: clock.now(), ...drainNaming() },
      ]);
    }
    expect(addresses).toEqual([]);

    await runUntilIdle({ ...app, projects: directoryOf(TEST_PROJECT) });
    expect(app.world.noticesOfDrains.map(({ scope }) => scope.kind)).toEqual(["installation", "project"]);
  });
});

describe("an order that is no drain any more, or never was", () => {
  it("is not told when it was lifted, or became a pause, before a pass", async () => {
    const { app } = shopThatIsDrained();
    await drainOn(app, ON_SHOP);
    await liftDrainOn(app, ON_SHOP);
    await runUntilIdle(app);
    await drainOn(app, ON_SHOP);
    await giveOrderToHoldBack(app, ON_SHOP, PAUSE);
    await recordOrdersIn(app.store, newOrder(ON_INSTALLATION, "pause-of-all", PAUSE));
    await runUntilIdle(app);
    expect(app.world.noticesOfDrains).toEqual([]);
  });

  it.each([
    { what: "lifted", change: liftDrainOn },
    {
      what: "a pause",
      change: async (app: TestApplication) => {
        await giveOrderToHoldBack(app, ON_SHOP, PAUSE);
      },
    },
  ])(
    "is not told when it became $what after a pass found it over and before the notice left",
    async (row) => {
      const { app } = shopThatIsDrained();
      await drainOn(app, ON_SHOP);
      const changed = changeOnceDrainIsFoundOver(app, () => row.change(app, ON_SHOP));
      await runUntilIdle(app);
      expect(await changed).toBe("changed");
      expect(app.world.noticesOfDrains).toEqual([]);
      expect((await readOrdersIn(app.store, ON_SHOP))[0]).not.toHaveProperty("ownerToldAt");
    },
  );
});

describe("a drain whose work was taken up by hand after a pass found it over and before the notice left", () => {
  it("is told once that work ended, and not before", async () => {
    const policy = PolicySchema.parse({ ...TEST_POLICY, revisit: { times: 0 } });
    const { app, clock } = shopThatIsDrained({ policy });
    app.world.onIntegrate = failToReachRemote;
    await plan(app, stream, oneStep);
    await runPastPauses(app, clock);
    app.world.onIntegrate = () => {
      expect(app.world.noticesOfDrains).toEqual([]);
      return undefined;
    };
    await drainOn(app, ON_SHOP);
    const changed = changeOnceDrainIsFoundOver(app, () => tell(app, stream, { type: "ResumeStream" }));
    await runUntilIdle(app);
    expect(await changed).toBe("changed");
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(app.world.noticesOfDrains).toHaveLength(1);
  });
});

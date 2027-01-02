import { InstantSchema, PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { startReadyStreams } from "../../service/run.ts";
import { failToReachRemote } from "../../testing/beside-lasting-run.ts";
import { handClock } from "../../testing/clocks.ts";
import { TEST_POLICY, type TestApplication, testApplication } from "../../testing/fakes.ts";
import {
  BLOG_OF_ACME,
  drainNaming,
  ON_BLOG,
  ON_INSTALLATION,
  ON_SHOP,
  PAUSE,
  planStreamOf,
  readOrdersIn,
  SHOP_OF_ACME,
} from "../../testing/orders-to-hold-back.ts";
import { runPastPauses } from "../../testing/pauses.ts";
import { oneStep, plan, statusOf, stream, tell } from "../../testing/requests.ts";
import { giveOrderToDrain } from "../drain-work.ts";
import { giveOrderToHoldBack } from "../give-order.ts";

const named = (...names: string[]) => names.map((name) => StreamIdSchema.parse(name));

async function shopWithOneOfThreeStarted(): Promise<TestApplication> {
  const app = testApplication({ clock: handClock() });
  const started = await planStreamOf(app, SHOP_OF_ACME, "started");
  expect(await startReadyStreams(app)).toBe(1);
  expect((await statusOf(app, started)).status).toBe("running");
  await planStreamOf(app, SHOP_OF_ACME, "books");
  await planStreamOf(app, SHOP_OF_ACME, "maps");
  return app;
}

describe("giving an order to drain", () => {
  it("answers the order, and how many streams of its scope go on and wait", async () => {
    const app = await shopWithOneOfThreeStarted();
    await planStreamOf(app, BLOG_OF_ACME, "of-the-blog");
    const answer = await giveOrderToDrain(app, ON_SHOP, []);
    const [order] = await readOrdersIn(app.store, ON_SHOP);
    expect(answer).toEqual({ kind: "given", order, streams: { goingOn: 1, waiting: 2 } });
    expect(order).toMatchObject({ ...drainNaming(), scope: ON_SHOP, since: app.clock.now() });
  });

  it("counts the streams of every project for the whole installation", async () => {
    const app = await shopWithOneOfThreeStarted();
    await planStreamOf(app, BLOG_OF_ACME, "of-the-blog");
    expect(await giveOrderToDrain(app, ON_INSTALLATION, [])).toMatchObject({
      kind: "given",
      streams: { goingOn: 1, waiting: 3 },
    });
  });

  it("counts a named stream among those that go on, and leaves out one that is over", async () => {
    const app = await shopWithOneOfThreeStarted();
    await planStreamOf(app, SHOP_OF_ACME, "cancelled");
    await tell(app, StreamIdSchema.parse("cancelled"), { type: "CancelStream" });
    expect(await giveOrderToDrain(app, ON_SHOP, named("maps"))).toMatchObject({
      order: drainNaming("maps"),
      streams: { goingOn: 2, waiting: 1 },
    });
  });

  it("leaves out a stream that boros stopped and will not take up again by itself", async () => {
    const policy = PolicySchema.parse({ ...TEST_POLICY, revisit: { times: 0 } });
    const clock = handClock();
    const app = testApplication({ policy, clock });
    app.world.onIntegrate = failToReachRemote;
    await plan(app, stream, oneStep);
    await runPastPauses(app, clock);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked" });
    expect(await app.store.transaction((tx) => tx.openStreams())).toEqual([stream]);
    expect(await giveOrderToDrain(app, ON_SHOP, [])).toMatchObject({ streams: { goingOn: 0, waiting: 0 } });
  });

  it("given again, answers since when it stood, with the streams as they are now", async () => {
    const app = await shopWithOneOfThreeStarted();
    const { now } = app.clock;
    const since = now();
    await giveOrderToDrain(app, ON_SHOP, []);
    await planStreamOf(app, SHOP_OF_ACME, "pens");
    app.clock.now = () => InstantSchema.parse(since + 5);
    expect(await giveOrderToDrain(app, ON_SHOP, [])).toMatchObject({
      kind: "stood_already",
      order: { since },
      streams: { goingOn: 1, waiting: 3 },
    });
  });

  it("counts as waiting what an order of the other scope holds", async () => {
    const paused = await shopWithOneOfThreeStarted();
    await giveOrderToHoldBack(paused, ON_INSTALLATION, PAUSE);
    expect(await giveOrderToDrain(paused, ON_SHOP, named("maps"))).toMatchObject({
      streams: { goingOn: 0, waiting: 3 },
    });

    const drained = await shopWithOneOfThreeStarted();
    await giveOrderToHoldBack(drained, ON_INSTALLATION, drainNaming());
    expect(await giveOrderToDrain(drained, ON_SHOP, named("maps"))).toMatchObject({
      streams: { goingOn: 1, waiting: 2 },
    });
  });

  it("is refused with each name that is no stream of the scope, and records nothing", async () => {
    const app = await shopWithOneOfThreeStarted();
    await planStreamOf(app, BLOG_OF_ACME, "of-the-blog");
    expect(await giveOrderToDrain(app, ON_SHOP, named("maps", "of-the-blog", "nowhere"))).toEqual({
      kind: "refused",
      namesOutsideScope: ["of-the-blog", "nowhere"],
    });
    for (const scope of [ON_SHOP, ON_BLOG, ON_INSTALLATION])
      expect(await readOrdersIn(app.store, scope)).toEqual([]);
  });
});
